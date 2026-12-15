import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeRemoteRelayFrame, remoteProtocolSha256, parseRemoteControlFrame, parseRemoteRelayFrame, type RemoteControlFrame, type RemoteRelayFrame } from '@owndsh/contracts';
import { SecureDshLink, encodeKey, generateNoiseKeyPair, remoteFrameId, remoteLinkRetryable, type DshCarrier } from '@owndsh/remote-core';
import { client } from '@/api/generated/client.gen';
import { connectBrowserWorkspace, type WorkspaceLinkState } from './browser-link';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const close of cleanups.splice(0)) close(); vi.useRealTimers(); vi.unstubAllGlobals(); client.setConfig({ baseUrl: '' }); });

function server(busy: false | 'reject' | 'error' = false, relayOnly = false, splitRelay = false) {
  const key = generateNoiseKeyPair();
  const linkId = remoteFrameId('rln');
  let host: SecureDshLink | undefined;
  let socket: Socket | undefined;
  let dataSocket: Socket | undefined;
  const bindingId = crypto.randomUUID();
  let controllerPublicKey = '';
  const ciphertexts: Uint8Array[] = [];
  const controls: string[] = [];
  const identities: unknown[] = [];
  let tickets = 0;
  const requests: string[] = [];
  const carrier: DshCarrier = {
    fetch: async (path, init) => {
      requests.push(path);
      return new Response(path === '/api/echo' ? init.body : `host:${path}`);
    },
    openMux: () => Promise.reject(new Error('unused')),
    close() {},
  };
  class Socket extends EventTarget {
    static readonly OPEN = 1;
    readyState = 0;
    bufferedAmount = 0;
    binaryType: BinaryType = 'blob';
    constructor() { super(); queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }); }
    send(packet: string | Uint8Array): void {
      if (typeof packet !== 'string') {
        if (splitRelay && this !== dataSocket) throw new Error('binary on control');
        const frame = parseRemoteRelayFrame(packet);
        if (frame.kind !== 'data') throw new Error('unexpected binary control frame');
        ciphertexts.push(frame.payload);
        queueMicrotask(() => host?.relay(frame));
        return;
      }
      const value: unknown = JSON.parse(packet);
      if (typeof value === 'object' && value !== null && 'kind' in value) {
        const frame = parseRemoteRelayFrame(value);
        if (frame.kind !== 'close') throw new Error('unexpected JSON relay data');
        controls.push(frame.kind);
        queueMicrotask(() => host?.relay(frame));
        return;
      }
      const frame = parseRemoteControlFrame(value);
      controls.push(frame.type);
      if (frame.type === 'hello') {
        socket = this;
        identities.push(frame.payload);
        this.deliver({ v: 1, type: 'hello.ack', id: remoteFrameId(), ts: Date.now(), payload: { peerRole: 'controller', relayOnly, splitRelay, protocolSha256: remoteProtocolSha256, serverTime: Date.now() } });
      } else if (frame.type === 'relay.attach') {
        if (!splitRelay || frame.payload.bindingId !== bindingId ||
          frame.payload.linkId !== linkId || frame.payload.role !== 'controller' || frame.payload.deviceId !== '1' || this === socket) throw new Error('bad attach');
        dataSocket = this;
        const payload = { linkId, leaseId: crypto.randomUUID(), expiresAt: Date.now() + 60_000 };
        this.deliver({ v: 1, type: 'relay.ready', id: remoteFrameId(), ts: Date.now(), payload });
        host?.control({ v: 1, type: 'connection.lease.acquire', id: remoteFrameId(), ts: Date.now(), payload });
      } else if (frame.type === 'connection.resume') {
        this.deliver({ v: 1, type: 'connection.resumed', id: remoteFrameId(), ts: Date.now(),
          payload: { linkId, leaseId: frame.payload.leaseId, nextLeaseId: crypto.randomUUID(), expiresAt: Date.now() + 60_000 } });
      } else if (frame.type === 'connect.request') {
        if (busy === 'reject') { this.deliver({ v: 1, type: 'connect.reject', id: remoteFrameId(), ts: Date.now(), payload: { linkId, code: 'ENT_REMOTE_BUSY' } }); return; }
        if (busy === 'error') { this.deliver({ v: 1, type: 'error', id: remoteFrameId(), ts: Date.now(), payload: { code: 'ENT_REMOTE_BUSY', message: 'peer already has a link', retryable: true } }); return; }
        host = new SecureDshLink({ role: 'host', linkId, hostDeviceId: '1', controllerId: frame.payload.controllerId,
          hostPublicKey: encodeKey(key.publicKey), controllerPublicKey, localKey: key,
          connection: { currentState: () => 'READY', send: data => this.deliver(splitRelay && data.type === 'connect.accept'
            ? { ...data, payload: { ...data.payload, bindingId } } : data), sendRelay: data => (dataSocket ?? this).deliver(data) },
          serverNow: Date.now, openCarrier: async () => carrier, closed() {},
        });
        host.control(frame);
      } else if (frame.type === 'connection.lease.acquire' || frame.type === 'connection.lease.renew') {
        const ack = { ...frame, payload: { ...frame.payload, expiresAt: Date.now() + 60_000 } };
        this.deliver(ack);
        queueMicrotask(() => host?.control(ack));
      } else queueMicrotask(() => host?.control(frame));
    }
    close(): void { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new CloseEvent('close', { code: 1000 })); }
    deliver(frame: RemoteControlFrame | RemoteRelayFrame): void {
      const packet = 'kind' in frame ? encodeRemoteRelayFrame(frame) : JSON.stringify(frame);
      this.receive(typeof packet === 'string' ? packet : packet.slice().buffer);
    }
    receive(data: string | ArrayBuffer): void {
      if (typeof data !== 'string' && this.binaryType !== 'arraybuffer') throw new Error('socket requires arraybuffer mode');
      queueMicrotask(() => { if (this.readyState === 1) this.dispatchEvent(new MessageEvent('message', { data })); });
    }
  }
  vi.stubGlobal('WebSocket', Socket);
  client.setConfig({ baseUrl: location.origin });
  vi.stubGlobal('fetch', async (input: Request) => {
    const request: unknown = JSON.parse(await input.text());
    if (typeof request !== 'object' || request === null || !('controllerPublicKey' in request) || typeof request.controllerPublicKey !== 'string') throw new Error('invalid test request');
    tickets++;
    controllerPublicKey = request.controllerPublicKey;
    return Response.json({ requestId: remoteFrameId('req'), data: { ticket: 't'.repeat(32), linkId, deviceId: '1', expiresAt: new Date(Date.now() + 60_000).toISOString(), iceServers: [], hostPublicKey: encodeKey(key.publicKey) } });
  });
  cleanups.push(() => host?.close(false));
  return {
    ciphertexts, requests, controls, identities, tickets: () => tickets,
    receive: (data: string | ArrayBuffer) => socket!.receive(data),
    setBuffered: (amount: number) => { socket!.bufferedAmount = amount; },
    disconnect(code: number, data = false) {
      const target = (data ? dataSocket : socket)!;
      target.readyState = 3;
      if (code === 1006) target.dispatchEvent(new Event('error'));
      target.dispatchEvent(new CloseEvent('close', { code }));
    },
    close: (code: string, target = linkId) => socket?.deliver({ v: 1, kind: 'close', linkId: target, seq: 0, code }),
  };
}

describe('browser secure workspace link', () => {
  it.each([
    ['2', undefined],
    ['1', encodeKey(generateNoiseKeyPair().publicKey)],
  ] as const)('rejects a changed ticket identity before opening the socket for device %s', async (deviceId, expectedHostKey) => {
    const fixture = server();
    await expect(connectBrowserWorkspace(deviceId, new AbortController().signal, () => {}, { expectedHostKey })).rejects.toThrow('ENT_REMOTE_IDENTITY_CHANGED');
    expect(fixture.controls).toEqual([]);
  });

  it.each(['ticket', 'dial'])('detaches the workspace abort handler after %s failure', async stage => {
    server();
    if (stage === 'ticket') vi.stubGlobal('fetch', async () => Response.json({ error: { code: 'ENT_REMOTE_BUSY' } }, { status: 409 }));
    else vi.stubGlobal('WebSocket', class { constructor() { throw new Error('dial failed'); } });
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    await expect(connectBrowserWorkspace('1', signal, () => {})).rejects.toThrow(stage === 'ticket' ? 'ENT_REMOTE_BUSY' : 'dial failed');
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]![1]);
  });

  it('honors the relay-only gateway policy without creating an RTC peer', async () => {
    server(false, true);
    const opened = vi.fn();
    vi.stubGlobal('RTCPeerConnection', class { constructor() { opened(); } });
    const lifetime = new AbortController();
    cleanups.push(() => lifetime.abort());
    const link = await connectBrowserWorkspace('1', lifetime.signal, () => {});
    expect(await (await link.fetch('/api/session/list', { method: 'GET', headers: {} })).text()).toBe('host:/api/session/list');
    expect(link.transport).toBe('relay');
    expect(opened).not.toHaveBeenCalled();
  });

  it('performs real Noise and lease before allowing a remote request, then releases on page exit', async () => {
    const { ciphertexts } = server();
    const lifetime = new AbortController();
    const states: WorkspaceLinkState[] = [];
    const link = await connectBrowserWorkspace('1', lifetime.signal, state => states.push(state));
    expect(states.at(-1)).toEqual({ kind: 'ready' });
    expect(await (await link.fetch('/api/session/list', { method: 'POST', headers: {} })).text()).toBe('host:/api/session/list');
    expect(ciphertexts.length).toBeGreaterThan(0);
    expect(ciphertexts.every(bytes => !new TextDecoder().decode(bytes).includes('/api/session/list'))).toBe(true);
    lifetime.abort();
    expect(link.signal.aborted).toBe(true);
    expect(() => link.fetch('/api/session/prompt', { method: 'POST', headers: {} })).toThrow();
  });

  it('preserves binary bodies across multiple encrypted relay frames', async () => {
    const fixture = server();
    const lifetime = new AbortController();
    cleanups.push(() => lifetime.abort());
    const link = await connectBrowserWorkspace('1', lifetime.signal, () => {});
    const bytes = Uint8Array.from({ length: 140_003 }, (_, i) => i % 256);
    const response = await link.fetch('/api/echo', { method: 'POST', headers: {}, body: new Response(bytes).body! });
    expect(await response.arrayBuffer()).toEqual(bytes.buffer);
    expect(fixture.ciphertexts.length).toBeGreaterThan(1);
    expect(fixture.requests).toEqual(['/api/echo']);
  });

  it.each([
    ['legacy JSON relay data', JSON.stringify({ v: 1, kind: 'data', linkId: remoteFrameId('rln'), seq: 0, payload: 'AQID' })],
    ['truncated binary relay data', new Uint8Array([1, 2, 3]).buffer],
  ] as const)('rejects %s before dispatch', async (_name, packet) => {
    const fixture = server();
    const states: WorkspaceLinkState[] = [];
    const link = await connectBrowserWorkspace('1', new AbortController().signal, state => states.push(state));
    fixture.receive(packet);
    await Promise.resolve();
    expect(link.signal.aborted).toBe(true);
    expect(states.at(-1)).toEqual({ kind: 'closed', code: 'ENT_REMOTE_PROTOCOL' });
  });

  it('waits out a transient socket backlog and delivers queued requests once in order', async () => {
    vi.useFakeTimers();
    const fixture = server();
    const lifetime = new AbortController();
    cleanups.push(() => lifetime.abort());
    const link = await connectBrowserWorkspace('1', lifetime.signal, () => {});
    fixture.setBuffered(5 * 1024 * 1024);
    const paths = ['/api/session/first', '/api/session/second'];
    const responses = Promise.allSettled(paths.map(path => link.fetch(path, { method: 'POST', headers: {} }).then(r => r.text())));
    await vi.advanceTimersByTimeAsync(100);
    expect(link.signal.aborted).toBe(false);
    expect(fixture.ciphertexts).toEqual([]);
    fixture.setBuffered(512 * 1024 - 1);
    await vi.advanceTimersByTimeAsync(100);
    expect(fixture.ciphertexts).toEqual([]);
    fixture.setBuffered(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(await responses).toEqual(paths.map(path => ({ status: 'fulfilled', value: `host:${path}` })));
    expect(fixture.requests).toEqual(paths);
  });

  it('renews the lease but recovers when two health probes cannot cross the backlog', async () => {
    vi.useFakeTimers();
    const fixture = server();
    const states: WorkspaceLinkState[] = [];
    const link = await connectBrowserWorkspace('1', new AbortController().signal, state => states.push(state));
    fixture.setBuffered(3 * 1024 * 1024);
    const failed = expect(link.fetch('/api/session/list', { method: 'GET', headers: {} })).rejects.toThrow('ENT_REMOTE_CLOSED');
    await vi.advanceTimersByTimeAsync(10_000);
    fixture.setBuffered(2 * 1024 * 1024);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(link.signal.aborted).toBe(false);
    expect(fixture.controls).toContain('connection.lease.renew');
    fixture.setBuffered(1024 * 1024);
    await vi.advanceTimersByTimeAsync(1_000);
    await failed;
    expect(remoteLinkRetryable(link)).toBe(true);
    expect(fixture.ciphertexts).toEqual([]);
    expect(states.at(-1)).toEqual({ kind: 'closed', code: 'ENT_REMOTE_CLOSED' });
  });

  it('reports timeout when buffered data stops draining', async () => {
    vi.useFakeTimers();
    const fixture = server();
    const states: WorkspaceLinkState[] = [];
    const link = await connectBrowserWorkspace('1', new AbortController().signal, state => states.push(state));
    fixture.setBuffered(1024 * 1024);
    const failed = expect(link.fetch('/api/session/list', { method: 'GET', headers: {} })).rejects.toThrow('ENT_REMOTE_TIMEOUT');
    await vi.advanceTimersByTimeAsync(15_000);
    await failed;
    expect(fixture.requests).toEqual([]);
    expect(states.at(-1)).toEqual({ kind: 'closed', code: 'ENT_REMOTE_TIMEOUT' });
  });

  it('sends close immediately and clears pending capacity checks on page exit', async () => {
    vi.useFakeTimers();
    const fixture = server();
    const lifetime = new AbortController();
    const link = await connectBrowserWorkspace('1', lifetime.signal, () => {});
    fixture.setBuffered(5 * 1024 * 1024);
    const failed = expect(link.fetch('/api/session/list', { method: 'GET', headers: {} })).rejects.toThrow('ENT_REMOTE_CLOSED');
    await vi.advanceTimersByTimeAsync(20);
    lifetime.abort();
    await failed;
    expect(fixture.controls.at(-1)).toBe('close');
    expect(vi.getTimerCount()).toBe(0);
    fixture.setBuffered(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(fixture.ciphertexts).toEqual([]);
  });

  it.each([
    [1006, 'ENT_PLATFORM_UNAVAILABLE'],
    [4503, 'ENT_PLATFORM_UNAVAILABLE'],
    [4510, 'ENT_REMOTE_AUTH_UNAVAILABLE'],
    [4001, 'ENT_AUTH_REQUIRED'],
    [4003, 'ENT_AUTH_REQUIRED'],
  ] as const)('reports socket close %i once and stops pending sends', async (transportCode, code) => {
    vi.useFakeTimers();
    const fixture = server();
    const states: WorkspaceLinkState[] = [];
    const link = await connectBrowserWorkspace('1', new AbortController().signal, state => states.push(state));
    fixture.setBuffered(1024 * 1024);
    const failed = expect(link.fetch('/api/session/list', { method: 'GET', headers: {} })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(20);
    fixture.disconnect(transportCode);
    expect(remoteLinkRetryable(link)).toBe(transportCode === 1006 || transportCode === 4503);
    await failed;
    expect(states.filter(state => state.kind === 'closed')).toEqual([{ kind: 'closed', code, transportCode }]);
    expect(fixture.ciphertexts).toEqual([]);
  });

  it.each(['resume', 'changed', 'abort'] as const)('checks membership before replacing a direct link control socket (%s)', async outcome => {
    vi.useFakeTimers();
    const fixture = server();
    const states: WorkspaceLinkState[] = [];
    const lifetime = new AbortController();
    const recheckMember = vi.fn(async (signal: AbortSignal) => {
      if (outcome === 'changed') throw new Error('ENT_REMOTE_MEMBER_CHANGED');
      if (outcome === 'abort') { lifetime.abort(); expect(signal.aborted).toBe(true); }
    });
    const link = await connectBrowserWorkspace('1', lifetime.signal, state => states.push(state), { recheckMember });
    const route = vi.spyOn(link as SecureDshLink, 'transport', 'get').mockReturnValue('p2p');
    cleanups.push(() => { route.mockRestore(); lifetime.abort(); });
    fixture.disconnect(1006);
    expect(states.at(-1)).toEqual({ kind: 'ready' });
    await vi.advanceTimersByTimeAsync(500);
    expect(recheckMember).toHaveBeenCalledOnce();
    expect(fixture.tickets()).toBe(1);
    if (outcome === 'resume') {
      expect(fixture.identities).toEqual([fixture.identities[0], fixture.identities[0]]);
      expect(fixture.controls.at(-1)).toBe('connection.resume');
      expect(link.signal.aborted).toBe(false);
      expect(states.at(-1)).toEqual({ kind: 'ready' });
      fixture.disconnect(4510);
      expect(states.at(-1)).toEqual({ kind: 'closed', code: 'ENT_REMOTE_AUTH_UNAVAILABLE', transportCode: 4510 });
    } else {
      expect(fixture.identities).toHaveLength(1);
      if (outcome === 'changed') expect(states.at(-1)).toEqual({ kind: 'closed', code: 'ENT_REMOTE_MEMBER_CHANGED' });
    }
    expect(link.signal.aborted).toBe(true);
    expect(remoteLinkRetryable(link)).toBe(false);
    expect(states.filter(state => state.kind === 'closed')).toHaveLength(1);
  });

  it('keeps a separate relay open across control replacement and retires it on binary connection loss', async () => {
    vi.useFakeTimers();
    const fixture = server(false, true, true);
    const recheckMember = vi.fn(async () => {});
    const lifetime = new AbortController();
    cleanups.push(() => lifetime.abort());
    const link = await connectBrowserWorkspace('1', lifetime.signal, () => {}, { recheckMember });
    expect(link.transport).toBe('relay');
    fixture.disconnect(1006);
    expect(await (await link.fetch('/api/session/prompt', { method: 'POST', headers: {} })).text()).toBe('host:/api/session/prompt');
    await vi.advanceTimersByTimeAsync(500);
    expect(recheckMember).toHaveBeenCalledOnce();
    expect(fixture.controls.filter(type => type === 'relay.attach')).toHaveLength(1);
    expect(fixture.controls.at(-1)).toBe('connection.resume');
    expect(await (await link.fetch('/api/session/list', { method: 'GET', headers: {} })).text()).toBe('host:/api/session/list');
    expect(fixture.tickets()).toBe(1);
    expect(fixture.requests).toEqual(['/api/session/prompt', '/api/session/list']);
    fixture.disconnect(1006, true);
    expect(remoteLinkRetryable(link)).toBe(true);
  });

  it('preserves takeover close reason only for this exact link and fences subsequent requests', async () => {
    const fixture = server();
    const states: WorkspaceLinkState[] = [];
    const link = await connectBrowserWorkspace('1', new AbortController().signal, state => states.push(state));
    fixture.close('ENT_REMOTE_TAKEN_OVER', remoteFrameId('rln'));
    await Promise.resolve();
    expect(link.signal.aborted).toBe(false);
    fixture.close('ENT_REMOTE_TAKEN_OVER');
    await Promise.resolve();
    expect(link.signal.aborted).toBe(true);
    expect(states.at(-1)).toEqual({ kind: 'closed', code: 'ENT_REMOTE_TAKEN_OVER' });
    expect(remoteLinkRetryable(link)).toBe(false);
    expect(() => link.fetch('/api/session/prompt', { method: 'POST', headers: {} })).toThrow();
  });

  it.each(['reject', 'error'] as const)('preserves the occupied-device %s instead of replacing it with a network error', async busy => {
    server(busy);
    const states: WorkspaceLinkState[] = [];
    await expect(connectBrowserWorkspace('1', new AbortController().signal, state => states.push(state))).rejects.toThrow('ENT_REMOTE_BUSY');
    expect(states.at(-1)).toEqual({ kind: 'closed', code: 'ENT_REMOTE_BUSY' });
  });
});
