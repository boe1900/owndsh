import { deferred } from '@owndsh/remote-core'
import { encodeRemoteRelayFrame, remoteProtocolSha256, parseRemoteControlFrame, parseRemoteRelayFrame, type RemoteConnectionState, type RemoteControlFrame, type RemoteRelayFrame } from '@owndsh/contracts'

export interface RemoteSocketLike {
  send(data: string | Uint8Array): void | Promise<void>
  close(code?: number, reason?: string): void
  addEventListener(type: 'message' | 'close' | 'error', listener: (event: { readonly data?: unknown; readonly code?: number }) => void): void
}

export interface RemoteSocketFactory {
  open(url: string, accessToken: string, signal: AbortSignal): Promise<RemoteSocketLike>
}

export interface RemoteConnectionListener {
  onFrame?(frame: RemoteControlFrame): void
  onRelay?(frame: RemoteRelayFrame): void
  onState?(state: RemoteConnectionState, cause?: 'ENT_REMOTE_NETWORK'): void
  onSessionRejected?(): void
  onDeviceRevoked?(): void
}

export interface RemoteHostIdentity {
  readonly deviceId: string
  readonly role?: 'host' | 'controller'
  readonly publicKey?: string
  readonly capabilities: readonly ('remote.connect' | 'host.describe')[]
}

export class RemoteServerConnection {
  private state: RemoteConnectionState = 'IDLE'
  private socket: RemoteSocketLike | undefined
  private policyRelayOnly = true
  private dedicatedRelay = false
  private dialRelay: ((signal: AbortSignal) => Promise<RemoteSocketLike>) | undefined
  get splitRelay(): boolean { return this.dedicatedRelay }
  get relayOnly(): boolean { return this.policyRelayOnly }
  private revocationNotified = false
  private generation = 0
  private failure = 'ENT_REMOTE_CLOSED'
  private pendingReady: { resolve(): void; reject(reason: Error): void; dial: AbortController } | undefined

  constructor(private readonly listener: RemoteConnectionListener = {}) {}

  currentState(): RemoteConnectionState {
    return this.state
  }

  async connect(
    url: string,
    accessToken: string,
    factory: RemoteSocketFactory,
    signal: AbortSignal,
    identity?: RemoteHostIdentity,
    initialRequest?: () => Extract<RemoteControlFrame, { type: 'connect.request' }>,
  ): Promise<void> {
    if (this.state !== 'IDLE' && this.state !== 'CLOSED') throw new Error(`remote connection cannot start from ${this.state}`)
    const generation = ++this.generation
    this.revocationNotified = false
    this.failure = 'ENT_REMOTE_CLOSED'
    this.policyRelayOnly = true
    this.dedicatedRelay = false
    const dial = new AbortController()
    const ready = deferred<void>()
    this.pendingReady = { ...ready, dial }
    const open = async () => {
      const opening = factory.open(url, accessToken, dial.signal)
      // Build Noise IK while the authenticated upgrade is in flight. If key
      // validation fails, also dispose a socket which finishes opening later.
      let request: ReturnType<NonNullable<typeof initialRequest>> | undefined
      try { request = initialRequest?.() }
      catch (error) {
        void opening.then(socket => socket.close(), () => {})
        throw error
      }
      const socket = await opening
      if (generation !== this.generation) { socket.close(); return }
      this.socket = socket
      this.dialRelay = signal => factory.open(url, accessToken, signal)
      socket.addEventListener('message', event => {
        if (generation !== this.generation || this.socket !== socket) return
        try { this.receive(typeof event.data === 'string' ? JSON.parse(event.data) : event.data, identity?.role ?? 'host') }
        catch { this.failure = 'ENT_REMOTE_PROTOCOL'; this.close(4400, 'invalid remote frame') }
      })
      socket.addEventListener('close', event => {
        if (generation !== this.generation) return
        if (event.code === 4001 || event.code === 4003) {
          this.failure = 'ENT_AUTH_REQUIRED'
          this.listener.onSessionRejected?.()
        } else if (event.code === 4510) this.failure = 'ENT_REMOTE_AUTH_UNAVAILABLE'
        this.close(1000, 'carrier closed', event.code === 1006 || event.code === 4503 ? 'ENT_REMOTE_NETWORK' : undefined)
      })
      socket.addEventListener('error', event => {
        if (generation === this.generation) this.close(1011, 'carrier error', event.code === 1002 ? undefined : 'ENT_REMOTE_NETWORK')
      })
      this.transition('AUTHENTICATED')
      if (!identity) { ready.resolve(); return }
      this.send({ v: 1, type: 'hello', id: frameId(), ts: Date.now(), payload: {
        role: identity.role ?? 'host', deviceId: identity.deviceId, capabilities: [...identity.capabilities],
        protocolSha256: remoteProtocolSha256,
        ...(identity.publicKey === undefined ? {} : { publicKey: identity.publicKey }),
      } })
      if (request) this.send(request)
    }
    const abort = () => { if (generation === this.generation) this.close(1000, 'aborted') }
    const timeout = setTimeout(() => {
      if (generation !== this.generation) return
      this.failure = 'ENT_REMOTE_TIMEOUT'
      this.close(4408, 'handshake timeout')
    }, 10_000)
    timeout.unref?.()
    signal.addEventListener('abort', abort, { once: true })
    try {
      this.transition('CONNECTING')
      if (signal.aborted) abort()
      else if (!dial.signal.aborted) void open().catch(ready.reject)
      await ready.promise
      if (generation !== this.generation) throw new Error(this.failure)
    } catch (error) {
      if (generation === this.generation) this.close(1011, 'connection failed')
      throw error
    } finally {
      if (generation === this.generation) this.pendingReady = undefined
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
    }
  }

  send(frame: RemoteControlFrame): void {
    if (this.socket === undefined || !['AUTHENTICATED', 'READY'].includes(this.state)) throw new Error('remote connection is not open')
    void this.write(JSON.stringify(frame)).catch(() => {})
  }

  sendPresence(
    state: 'READY' | 'REFRESHING' | 'SIGNED_OUT' | 'REVOKED',
    capabilities: readonly ('remote.connect' | 'host.describe')[],
    remoteEnabled: boolean,
    lastSeenAt = Date.now(),
  ): void {
    this.send({
      v: 1,
      type: 'presence.update',
      id: frameId(),
      ts: Date.now(),
      payload: { state, remoteEnabled, capabilities: [...capabilities], lastSeenAt },
    })
  }

  openRelay(signal: AbortSignal): Promise<RemoteSocketLike> {
    if (!this.dedicatedRelay || !this.dialRelay || this.state !== 'READY') throw new Error('ENT_REMOTE_CLOSED')
    return this.dialRelay(signal)
  }

  sendRelay(frame: RemoteRelayFrame): void | Promise<void> {
    if (this.socket === undefined || !['AUTHENTICATED', 'READY'].includes(this.state)) throw new Error('remote connection is not open')
    if (this.dedicatedRelay && frame.kind === 'data') throw new Error('ENT_REMOTE_PROTOCOL')
    return this.write(encodeRemoteRelayFrame(frame))
  }

  private async write(data: string | Uint8Array): Promise<void> {
    const socket = this.socket
    if (!socket) throw new Error('ENT_REMOTE_CLOSED')
    try { await socket.send(data) }
    catch (error) {
      if (this.socket === socket) this.close(1011, 'send failed', 'ENT_REMOTE_NETWORK')
      throw error
    }
  }

  close(code = 1000, reason = 'client closing', cause?: 'ENT_REMOTE_NETWORK'): void {
    ++this.generation
    const socket = this.socket
    this.socket = undefined
    this.dialRelay = undefined
    this.pendingReady?.dial.abort()
    if (cause) this.failure = cause
    this.pendingReady?.reject(new Error(this.failure))
    this.pendingReady = undefined
    if (this.state !== 'REVOKED') this.transition('CLOSING')
    socket?.close(code, reason)
    if (this.state !== 'REVOKED') this.transition('CLOSED', cause)
  }

  resetAfterExplicitRecovery(): void {
    if (this.state !== 'REVOKED' || this.socket !== undefined) return
    this.state = 'IDLE'
    this.listener.onState?.('IDLE')
  }

  private receive(value: unknown, role: 'host' | 'controller'): void {
    if (value instanceof Uint8Array || (typeof value === 'object' && value !== null && 'kind' in value)) {
      const frame = parseRemoteRelayFrame(value)
      if (this.dedicatedRelay && frame.kind === 'data') throw new Error('ENT_REMOTE_PROTOCOL')
      this.listener.onRelay?.(frame)
      return
    }
    const frame = parseRemoteControlFrame(value)
    if (frame.type === 'hello.ack') {
      if (this.state !== 'AUTHENTICATED' || frame.payload.peerRole !== role || frame.payload.protocolSha256 !== remoteProtocolSha256) throw new Error('ENT_REMOTE_PROTOCOL_MISMATCH')
      this.policyRelayOnly = frame.payload.relayOnly
      this.dedicatedRelay = frame.payload.splitRelay === true
      this.transition('READY'); this.pendingReady?.resolve(); this.pendingReady = undefined
    }
    if (frame.type === 'connect.reject') this.failure = frame.payload.code
    if (frame.type === 'error') {
      this.failure = frame.payload.code
      this.pendingReady?.reject(new Error(this.failure))
    }
    this.listener.onFrame?.(frame)
    if (frame.type === 'error' && frame.payload.code === 'ENT_DEVICE_REVOKED' && !this.revocationNotified) {
      this.revocationNotified = true
      this.transition('REVOKED')
      this.listener.onDeviceRevoked?.()
      if (this.socket) this.close(4003, 'REVOKED')
    }
  }

  private transition(state: RemoteConnectionState, cause?: 'ENT_REMOTE_NETWORK'): void {
    if (this.state === 'REVOKED' && state !== 'REVOKED') return
    if (this.state === state) return
    this.state = state
    this.listener.onState?.(state, cause)
  }
}

function frameId(): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `rf_${Array.from({ length: 26 }, (_, index) => alphabet[bytes[index % bytes.length]! & 31]).join('')}`
}
