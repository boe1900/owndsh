import { type RemoteDshLink } from '@owndsh/remote-core';

const NATIVE_IMAGE_PATHS = new Set(['/api/file', '/api/plugin-manager/detail-file', '/api/plugin-market/detail-file']);

export async function loadNativeImage(link: RemoteDshLink, input: string, signal: AbortSignal): Promise<{ url: string; dispose(): void }> {
  const target = new URL(input, location.origin);
  if (target.origin !== location.origin || !NATIVE_IMAGE_PATHS.has(target.pathname)) return { url: input, dispose() {} };
  const active = AbortSignal.any([link.signal, signal]);
  active.throwIfAborted();
  const response = await link.fetch(target.pathname + target.search, { method: 'GET', headers: {}, signal: active });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
    await response.body?.cancel();
    throw new Error('ENT_REMOTE_MEDIA_UNAVAILABLE');
  }
  const blob = await response.blob();
  active.throwIfAborted();
  const url = URL.createObjectURL(blob);
  return { url, dispose: () => URL.revokeObjectURL(url) };
}
