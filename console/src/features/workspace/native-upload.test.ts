// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MAX_REMOTE_UPLOAD_BYTES, type RemoteDshLink } from '@owndsh/remote-core';
import { createNativeUpload } from './native-upload';

const path = 'api/session/uploadFileBinary?sessionId=s1&name=a.pdf';
const init = { method: 'POST', headers: { 'content-type': 'application/octet-stream' } };

function fixture() {
  const lifetime = new AbortController();
  const fetch = vi.fn<RemoteDshLink['fetch']>(async (_path, request) => {
    const buffer = await new Response(request.body).arrayBuffer();
    return Response.json({ ok: true, value: { bytes: buffer.byteLength } });
  });
  const link: RemoteDshLink = { id: 'id', linkId: 'link', deviceId: '1', signal: lifetime.signal, fetch, openMux: vi.fn(), close: () => lifetime.abort() };
  return { lifetime, link, fetch };
}

beforeEach(() => { vi.stubGlobal('location', new URL('https://console.invalid/workspace.html')); });
afterEach(() => vi.unstubAllGlobals());

it('streams a browser file with progress and preserves the response', async () => {
  const { link, fetch } = fixture();
  const upload = createNativeUpload(() => link);
  const file = new File([new Uint8Array(2_000_000)], 'a.pdf');
  const progress = vi.fn();
  const result = await upload.fetch(path, { ...init, body: file }, progress);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]?.[0]).toBe('/' + path);
  expect(progress).toHaveBeenLastCalledWith({ loaded: file.size, total: file.size });
  expect(await result.json()).toEqual({ ok: true, value: { bytes: file.size } });
});

it.each(['link', 'user'])('propagates %s cancellation without moving the body to a new generation', async action => {
  const first = fixture(), next = fixture();
  let current = first.link;
  const upload = createNativeUpload(() => current);
  const user = new AbortController();
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ cancel });
  const pending = upload.fetch(path, { ...init, signal: user.signal, body: stream });
  current = next.link;
  (action === 'link' ? first.lifetime : user).abort();
  await expect(pending).rejects.toThrow();
  expect(cancel).toHaveBeenCalledOnce();
  expect(first.fetch).toHaveBeenCalledOnce();
  expect(next.fetch).not.toHaveBeenCalled();
});

it('rejects untrusted routes and oversized files before invoking the carrier', async () => {
  const { link, fetch } = fixture();
  const upload = createNativeUpload(() => link);
  for (const input of ['https://other.invalid/' + path, '/api/session/prompt']) {
    await expect(upload.fetch(input, { ...init, body: new Blob() })).rejects.toThrow('ENT_REMOTE_DENIED');
  }
  const file = new Blob();
  Object.defineProperty(file, 'size', { value: MAX_REMOTE_UPLOAD_BYTES + 1 });
  await expect(upload.fetch(path, { ...init, body: file })).rejects.toThrow('128 MiB');
  expect(fetch).not.toHaveBeenCalled();
});
