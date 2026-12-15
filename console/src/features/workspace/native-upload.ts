import { MAX_REMOTE_UPLOAD_BYTES, type RemoteDshLink } from '@owndsh/remote-core';
import { nativeApiPath } from './native-transport';

type UploadProgress = (progress: { loaded: number; total?: number }) => void;
const sizeError = () => new Error(`单个远程附件不能超过 ${MAX_REMOTE_UPLOAD_BYTES / 1024 / 1024} MiB`);

export function createNativeUpload(getLink: () => RemoteDshLink) {
  return {
    async fetch(input: string | URL, init: RequestInit, progress?: UploadProgress): Promise<Response> {
      const link = getLink();
      const signal = init.signal ? AbortSignal.any([link.signal, init.signal]) : link.signal;
      signal.throwIfAborted();
      const path = nativeApiPath(input.toString());
      const type = new Headers(init.headers).get('content-type');
      const source = init.body;
      if (init.method !== 'POST' || !path.startsWith('/api/session/uploadFileBinary?') || path.length > 8192
        || type !== 'application/octet-stream' || !(source instanceof Blob || source instanceof ReadableStream)) {
        throw new Error('ENT_REMOTE_DENIED');
      }
      const total = source instanceof Blob ? source.size : undefined;
      if (total !== undefined && total > MAX_REMOTE_UPLOAD_BYTES) throw sizeError();
      let loaded = 0;
      let last = -Infinity;
      const stream = source instanceof Blob ? source.stream() : source;
      const body = stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (!(chunk instanceof Uint8Array)) throw new Error('ENT_REMOTE_PROTOCOL');
          loaded += chunk.byteLength;
          if (loaded > MAX_REMOTE_UPLOAD_BYTES) throw sizeError();
          const now = performance.now();
          if (progress && (now - last >= 100 || loaded === total)) {
            progress({ loaded, ...(total === undefined ? {} : { total }) });
            last = now;
          }
          controller.enqueue(chunk);
        },
      }), { signal });
      try {
        const response = await link.fetch(path, { method: 'POST', headers: { 'content-type': type }, body, signal });
        signal.throwIfAborted();
        return response;
      } catch (error) {
        if (!body.locked) void body.cancel(error).catch(() => {});
        if (loaded > MAX_REMOTE_UPLOAD_BYTES) throw sizeError();
        if (link.signal.aborted) throw new Error('连接中断，请确认附件状态后重新上传。');
        signal.throwIfAborted();
        throw error;
      }
    },
  };
}
