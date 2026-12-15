import { describe, expect, it, vi } from 'vitest';
import { deferred, type DshFetchInit, type RemoteDshLink } from '@owndsh/remote-core';
import { createNativeTransport, nativeApiPath } from './native-transport';
import type { NativeAssembly } from './native-assembly';

const assembly: NativeAssembly = {
  harnessVersion: '0.3.0-rc.1', html: '', resources: { '/plugins/trusted/assets/whale-abcd.png': { file: '/native-workspace/assets/abc.png', sha256: 'a'.repeat(64), contentType: 'image/png' } },
  metadata: { '/api/settings/describe': { type: 'server-response', rpcId: 'captured', result: { ok: true, value: [] } } },
};
function fixture() {
  const fetch = vi.fn(async (_path: string, _init: DshFetchInit) => Response.json({ remote: true }));
  const link: RemoteDshLink = { id: 'test', linkId: 'test', deviceId: '1', signal: new AbortController().signal, fetch,
    openMux: () => Promise.reject(new Error('unused')), close() {} };
  return { link, fetch, transport: createNativeTransport(() => link, assembly) };
}

describe('native remote carrier boundary', () => {
  it('rebinds fixed assembly metadata to the current RPC request', async () => {
    const { fetch, transport } = fixture();
    const response = await transport.fetch('api/settings/describe', { method: 'POST', body: JSON.stringify({ type: 'client-request', rpcId: 'current', method: 'settings/describe', payload: {} }) });
    expect(await response.json()).toEqual({ type: 'server-response', rpcId: 'current', result: { ok: true, value: [] } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('forwards each mutation once and never falls back to local fetch', async () => {
    const { fetch, transport } = fixture();
    fetch.mockRejectedValueOnce(new Error('ENT_REMOTE_CLOSED'));
    await expect(transport.fetch('api/session/prompt', { method: 'POST', body: 'test' })).rejects.toThrow('ENT_REMOTE_CLOSED');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/session/prompt');
  });

  it('keeps pending requests and old sockets bound to their own generation', async () => {
    const old = fixture(), next = fixture();
    const loss = new AbortController();
    const send = deferred<void>();
    const pending = deferred<Response>();
    const end = deferred<void>();
    const mux = { send: vi.fn(() => send.promise), close: vi.fn(), messages: (async function* () { await end.promise; })() };
    const first = { ...old.link, signal: loss.signal, openMux: vi.fn(async () => mux), close: vi.fn() };
    const second = { ...next.link, openMux: vi.fn(async () => ({ ...mux, close: vi.fn() })), close: vi.fn() };
    let current: RemoteDshLink = first;
    const transport = createNativeTransport(() => current, assembly);
    const socketUrl = new URL('/api/remote.mux', location.origin).href.replace(/^http/, 'ws');
    const socket = transport.createWebSocket(socketUrl);
    await new Promise(resolve => socket.addEventListener('open', resolve));
    socket.send('subscribe');
    old.fetch.mockReturnValueOnce(pending.promise);
    const request = transport.fetch('/api/session/prompt', { method: 'POST' });
    loss.abort(new Error('ENT_REMOTE_NETWORK'));
    expect(socket.readyState).toBe(3);
    expect(mux.close).toHaveBeenCalledOnce();
    await expect(transport.fetch('/api/session/prompt', { method: 'POST' })).rejects.toThrow('ENT_REMOTE_NETWORK');
    const waiting = transport.createWebSocket(socketUrl);
    await new Promise(resolve => waiting.addEventListener('close', resolve));
    expect(first.openMux).toHaveBeenCalledOnce();
    current = second;
    const fresh = transport.createWebSocket(socketUrl);
    await new Promise(resolve => fresh.addEventListener('open', resolve));
    send.reject(new Error('old send failed'));
    pending.reject(new Error('old request failed'));
    await expect(request).rejects.toThrow('old request failed');
    expect(old.fetch).toHaveBeenCalledOnce();
    expect(next.fetch).not.toHaveBeenCalled();
    await transport.fetch('/api/session/list', { method: 'GET' });
    expect(next.fetch).toHaveBeenCalledOnce();
    expect(second.openMux).toHaveBeenCalledOnce();
    expect(second.close).not.toHaveBeenCalled();
    expect(first.close).not.toHaveBeenCalled();
    expect(fresh.readyState).toBe(1);
    fresh.close();
    end.resolve();
  });

  it('resolves only trusted frozen package assets without requesting the remote host', () => {
    const { fetch, transport } = fixture();
    expect(transport.resolveAsset('plugins/trusted/assets/whale-abcd.png')).toBe('/native-workspace/assets/abc.png');
    for (const ref of ['https://other.invalid/plugins/trusted/assets/whale-abcd.png', 'plugins/unknown/assets/whale.png', 'plugins/trusted/assets/whale-abcd.png#other']) {
      expect(() => transport.resolveAsset(ref)).toThrow('ENT_REMOTE_UI_RESOURCE');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects paths and sockets outside the single native API carrier', () => {
    const { transport } = fixture();
    for (const path of ['https://other.invalid/api/session/list', '/enterprise/admin/v1/members', '/api/session%2flist', '/api/session/list#other']) {
      expect(() => nativeApiPath(path)).toThrow('ENT_REMOTE_DENIED');
    }
    expect(() => transport.createWebSocket('ws://other.invalid/api/remote.mux')).toThrow('ENT_REMOTE_DENIED');
    expect(() => transport.createWebSocket(new URL('/api/other', location.origin).href.replace('http:', 'ws:'))).toThrow('ENT_REMOTE_DENIED');
  });
});
