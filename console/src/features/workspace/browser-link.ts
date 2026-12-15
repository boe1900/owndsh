import { encodeRemoteRelayFrame, remoteProtocolSha256, parseRemoteControlFrame, parseRemoteRelayFrame, remoteWebSocketUrl, type RemoteControlFrame, type RemoteRelayFrame } from '@owndsh/contracts';
import { remoteNetworkProfile, SendWindow, SecureDshLink, deferred, encodeKey, generateNoiseKeyPair, remoteFrameId, type RemoteDshLink, type RelaySocket, type SecureLinkConnection } from '@owndsh/remote-core';
import { browserPeerFactory } from './browser-peer';
import { issueWorkspaceTicket } from './workspace-api';

export type WorkspaceLinkState = { kind: 'connecting' } | { kind: 'secure' } | { kind: 'ready' } | { kind: 'closed'; code: string; transportCode?: number };

const SOCKET_FAILURES: Readonly<Partial<Record<number, string>>> = {
  1006: 'ENT_PLATFORM_UNAVAILABLE',
  4001: 'ENT_AUTH_REQUIRED',
  4003: 'ENT_AUTH_REQUIRED',
  4503: 'ENT_PLATFORM_UNAVAILABLE',
  4510: 'ENT_REMOTE_AUTH_UNAVAILABLE',
};
const RELAY_STALL_MS = 15_000;
const RELAY_MAX_WAIT_MS = 30_000;

class RelayWriter {
  private readonly window = new SendWindow();
  constructor(private readonly socket: WebSocket) {}
  async write(packet: string | Uint8Array<ArrayBuffer>, signal: AbortSignal, checkLease?: () => void): Promise<void> {
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error('ENT_REMOTE_CLOSED');
    if (typeof packet !== 'string' && this.socket.bufferedAmount > this.window.allowance(packet.byteLength)) {
      const started = performance.now();
      await this.waitForCapacity(this.window.allowance(packet.byteLength), signal);
      this.window.drained(performance.now() - started);
      if (this.socket.readyState !== WebSocket.OPEN) throw new Error('ENT_REMOTE_CLOSED');
    }
    checkLease?.();
    this.socket.send(packet);
  }
  private waitForCapacity(limit: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const started = performance.now();
    let lastProgress = started;
    let lowest = this.socket.bufferedAmount;
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const cancel = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        reject(new Error('ENT_REMOTE_CLOSED'));
      };
      const poll = () => {
        if (this.socket.readyState !== WebSocket.OPEN) return cancel();
        const amount = this.socket.bufferedAmount;
        const now = performance.now();
        if (amount < lowest) {
          lowest = amount;
          lastProgress = now;
        }
        const remaining = Math.min(started + RELAY_MAX_WAIT_MS, lastProgress + RELAY_STALL_MS) - now;
        if (amount > limit && remaining > 0) {
          timer = setTimeout(poll, Math.min(remaining, now - lastProgress < 100 ? 10 : 100));
          return;
        }
        signal.removeEventListener('abort', cancel);
        if (remaining <= 0) {
          reject(new Error('ENT_REMOTE_TIMEOUT'));
        } else resolve();
      };
      signal.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(poll, 10);
    });
  }
}

class BrowserConnection implements SecureLinkConnection {
  private readonly socket: WebSocket;
  private readonly writer: RelayWriter;
  private dedicatedRelay = false;
  get splitRelay(): boolean { return this.dedicatedRelay; }
  private policyRelayOnly = true;
  get relayOnly(): boolean { return this.policyRelayOnly; }
  private readonly ready = deferred<void>();
  private state: 'CONNECTING' | 'AUTHENTICATED' | 'READY' | 'CLOSED' = 'CONNECTING';
  private link: SecureDshLink | undefined;
  private clock = { remote: Date.now(), local: performance.now() };
  failure?: Extract<WorkspaceLinkState, { kind: 'closed' }>;
  private readonly timer: ReturnType<typeof setTimeout>;
  private initialRequest?: ReturnType<SecureDshLink['request']>;

  constructor(identity: { deviceId: string; publicKey: string }, private readonly onState?: (state: WorkspaceLinkState) => void) {
    this.socket = new WebSocket(remoteWebSocketUrl(location.origin));
    this.writer = new RelayWriter(this.socket);
    this.socket.binaryType = 'arraybuffer';
    this.timer = setTimeout(() => this.fail('ENT_REMOTE_TIMEOUT'), 10_000);
    void this.ready.promise.catch(() => {});
    this.socket.addEventListener('open', () => {
      if (this.state !== 'CONNECTING') return;
      this.state = 'AUTHENTICATED';
      this.send({ v: 1, type: 'hello', id: remoteFrameId(), ts: Date.now(), payload: {
        role: 'controller', deviceId: identity.deviceId, publicKey: identity.publicKey,
        capabilities: ['remote.connect', 'host.describe'], protocolSha256: remoteProtocolSha256,
      } });
      if (this.initialRequest) {
        this.send(this.initialRequest);
        delete this.initialRequest;
      }
    });
    this.socket.addEventListener('message', event => {
      try {
        if (this.state === 'CLOSED') return;
        const data: unknown = event.data;
        if (data instanceof ArrayBuffer) {
          if (this.splitRelay) throw new Error('ENT_REMOTE_PROTOCOL');
          const frame = parseRemoteRelayFrame(new Uint8Array(data));
          this.link?.relay(frame, this);
          return;
        }
        if (typeof data !== 'string' || data.length > 100_000) throw new Error('ENT_REMOTE_PROTOCOL');
        const value: unknown = JSON.parse(data);
        if (typeof value === 'object' && value !== null && 'kind' in value) {
          const frame = parseRemoteRelayFrame(value);
          if (frame.kind !== 'close') throw new Error('ENT_REMOTE_PROTOCOL');
          if (frame.linkId === this.link?.linkId) this.failure = { kind: 'closed', code: frame.code };
          this.link?.relay(frame, this);
        } else this.control(parseRemoteControlFrame(value));
      } catch { this.fail('ENT_REMOTE_PROTOCOL'); }
    });
    this.socket.addEventListener('close', event => {
      this.fail(SOCKET_FAILURES[event.code] ?? 'ENT_REMOTE_CLOSED', event.code === 1000 ? undefined : event.code);
    });
  }

  currentState(): string { return this.state; }
  serverNow = (): number => this.clock.remote + performance.now() - this.clock.local;
  async waitReady(signal: AbortSignal): Promise<void> {
    const abort = () => this.close();
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      await this.ready.promise;
      signal.throwIfAborted();
      if (this.state !== 'READY') throw new Error(this.failure?.code ?? 'ENT_REMOTE_CLOSED');
    } finally { signal.removeEventListener('abort', abort); }
  }
  bind(link: SecureDshLink, ticket?: string): void {
    this.link = link;
    if (ticket !== undefined) this.initialRequest = link.request(ticket);
  }
  send(frame: RemoteControlFrame): void {
    if (this.socket.readyState !== WebSocket.OPEN || this.state === 'CLOSED') throw new Error('ENT_REMOTE_CLOSED');
    this.socket.send(JSON.stringify(frame));
  }
  openRelay(signal: AbortSignal): Promise<RelaySocket> {
    signal.throwIfAborted();
    if (!this.splitRelay || this.state !== 'READY') throw new Error('ENT_REMOTE_CLOSED');
    const socket = new WebSocket(remoteWebSocketUrl(location.origin));
    socket.binaryType = 'arraybuffer';
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener('abort', abort);
        socket.removeEventListener('close', closed);
        socket.removeEventListener('open', opened);
      };
      const abort = () => { cleanup(); socket.close(); reject(signal.reason); };
      const closed = (event: CloseEvent) => { cleanup(); reject(new Error(SOCKET_FAILURES[event.code] ?? 'ENT_REMOTE_NETWORK')); };
      const opened = () => {
        cleanup();
        const writer = new RelayWriter(socket);
        resolve({
          send: (packet, checkLease) => writer.write(packet, signal, checkLease),
          close: (code, reason) => socket.close(code, reason),
          addEventListener: (type, listener) => {
            // Browsers report a generic error before the informative close code.
            if (type === 'message') socket.addEventListener(type, event => listener({ data: event.data }));
            if (type === 'close') socket.addEventListener(type, event => listener({ code: event.code }));
          },
        });
      };
      signal.addEventListener('abort', abort, { once: true });
      socket.addEventListener('close', closed);
      socket.addEventListener('open', opened);
    });
  }
  async sendRelay(frame: RemoteRelayFrame): Promise<void> {
    if (!this.link || this.socket.readyState !== WebSocket.OPEN || this.state !== 'READY') throw new Error('ENT_REMOTE_CLOSED');
    if (this.splitRelay && frame.kind === 'data') throw new Error('ENT_REMOTE_PROTOCOL');
    try { await this.writer.write(encodeRemoteRelayFrame(frame), this.link.signal); }
    catch (error) {
      if (error instanceof Error && error.message === 'ENT_REMOTE_TIMEOUT') this.fail(error.message);
      throw error;
    }
  }
  close(): void {
    if (this.state === 'CLOSED') return;
    this.state = 'CLOSED';
    clearTimeout(this.timer);
    this.ready.reject(new Error(this.failure?.code ?? 'ENT_REMOTE_CLOSED'));
    this.socket.close(1000, 'workspace closed');
  }
  private control(frame: RemoteControlFrame): void {
    if (frame.type === 'hello.ack') {
      if (this.state !== 'AUTHENTICATED' || frame.payload.protocolSha256 !== remoteProtocolSha256 || frame.payload.peerRole !== 'controller') throw new Error('ENT_REMOTE_PROTOCOL');
      if (frame.payload.serverTime !== undefined) this.clock = { remote: frame.payload.serverTime, local: performance.now() };
      this.policyRelayOnly = frame.payload.relayOnly;
      this.dedicatedRelay = frame.payload.splitRelay === true;
      this.state = 'READY'; clearTimeout(this.timer); this.ready.resolve();
    }
    if (frame.type === 'error' || (frame.type === 'connect.reject' && frame.payload.linkId === this.link?.linkId)) {
      this.failure = { kind: 'closed', code: frame.payload.code };
    }
    this.link?.control(frame, this);
    if (frame.type === 'connect.accept' && this.link && frame.payload.linkId === this.link.linkId && !this.link.signal.aborted) {
      this.onState?.({ kind: 'secure' });
    }
    if (frame.type === 'error' && (this.state !== 'READY' || !this.link)) this.fail(frame.payload.code);
  }
  private fail(code: string, transportCode?: number): void {
    if (this.state === 'CLOSED') return;
    this.failure = { kind: 'closed', code, ...(transportCode === undefined ? {} : { transportCode }) };
    this.close();
    this.link?.socketClosed(this, transportCode === 1006 || transportCode === 4503 || code === 'ENT_REMOTE_TIMEOUT' ? 'ENT_REMOTE_NETWORK' : code);
  }
}

export async function connectBrowserWorkspace(
  deviceId: string, signal: AbortSignal, onState: (state: WorkspaceLinkState) => void,
  options: { expectedHostKey?: string; relayOnly?: boolean; recheckMember?: (signal: AbortSignal) => Promise<void> } = {},
): Promise<RemoteDshLink> {
  onState({ kind: 'connecting' });
  const key = generateNoiseKeyPair();
  const controllerId = remoteFrameId('ctl');
  const controllerPublicKey = encodeKey(key.publicKey);
  const identity = { deviceId: controllerId, publicKey: controllerPublicKey };
  let connection: BrowserConnection | undefined;
  let link: SecureDshLink | undefined;
  const abort = () => { link?.close(); connection?.close(); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const ticket = await issueWorkspaceTicket(deviceId, { controllerDeviceId: controllerId, controllerPublicKey }, signal);
    signal.throwIfAborted();
    if (ticket.deviceId !== deviceId || (options.expectedHostKey !== undefined && ticket.hostPublicKey !== options.expectedHostKey)) {
      throw new Error('ENT_REMOTE_IDENTITY_CHANGED');
    }
    const initial = connection = new BrowserConnection(identity, onState);
    link = new SecureDshLink({ role: 'controller', linkId: ticket.linkId, hostDeviceId: deviceId, controllerId,
      hostPublicKey: ticket.hostPublicKey, controllerPublicKey, localKey: key, connection, serverNow: connection.serverNow,
      deferDirect: options.relayOnly,
      networkProfile: remoteNetworkProfile((navigator as Navigator & { connection?: { type?: string } }).connection?.type),
      createPeer: typeof RTCPeerConnection === 'function' ? browserPeerFactory(ticket.iceServers) : undefined,
      closeControl: () => initial.close(),
      reconnectControl: async reconnectSignal => {
        const combined = AbortSignal.any([signal, reconnectSignal]);
        if (!options.recheckMember || !link) throw new Error('ENT_AUTH_REQUIRED');
        connection = undefined;
        await options.recheckMember(combined);
        combined.throwIfAborted();
        const next = connection = new BrowserConnection(identity);
        next.bind(link);
        try {
          await next.waitReady(combined);
          return { connection: next, serverNow: next.serverNow, close: () => next.close() };
        } catch (error) { next.close(); throw error; }
      },
      closed: () => {
        signal.removeEventListener('abort', abort);
        initial.close();
        const reason: unknown = link?.signal.reason;
        const code = reason instanceof Error && reason.message !== 'ENT_REMOTE_NETWORK' && /^ENT_[A-Z_]+$/.test(reason.message) ? reason.message : 'ENT_REMOTE_CLOSED';
        onState(connection?.failure ?? { kind: 'closed', code });
      },
    });
    connection.bind(link, ticket.ticket);
    await initial.waitReady(signal);
    const ready = await link.ready.promise;
    onState({ kind: 'ready' });
    return ready;
  } catch (error) {
    signal.removeEventListener('abort', abort);
    abort();
    if (!link && connection?.failure) onState(connection.failure);
    throw error;
  } finally { key.secretKey.fill(0); }
}
