import { RelayChannel, type RelaySocket } from './relay-channel.js'
import { ControlRecovery } from './control-recovery.js'
import type { DirectPeerFactory } from './direct.js'
import { LinkRoutes, type RemoteNetworkProfile } from './routes.js'
import { LinkHealth } from './health.js'
import { LinkWriteQueue, priorityOf } from './write-queue.js'
import { DSH_CARRIER_VERSION, OWNDSH_CARRIER_REVISION, deferred, decodeCarrierFrame, encodeCarrierFrame, type CarrierFrame } from './carrier.js'
import { createNoisePrologue, decodeKey, NoiseSession, type NoiseKeyPair, type NoiseAcceleration } from './noise.js'
import { remoteProtocolSha256, type RemoteControlFrame, type RemoteRelayFrame, type RemoteLinkStats } from '@owndsh/contracts'
import { CarrierTunnel } from './carrier-tunnel.js'
import { encodeBase64, decodeBase64, remoteFrameId, remoteUuid, type DshCarrier, type DshFetchInit, type RemoteDshMux } from './carrier-types.js'
export interface SecureLinkConnection {
  readonly relayOnly?: boolean
  readonly splitRelay?: boolean
  openRelay?(signal: AbortSignal): Promise<RelaySocket>
  currentState(): string
  send(frame: RemoteControlFrame): void
  sendRelay(frame: RemoteRelayFrame): void | Promise<void>
}

export interface RemoteDshLink {
  stats?(): RemoteLinkStats
  resume?(networkChanged?: boolean, profile?: RemoteNetworkProfile): void
  readonly hostPublicKey?: string
  readonly transport?: 'relay' | 'p2p'
  readonly id: string
  readonly linkId: string
  readonly deviceId: string
  readonly signal: AbortSignal
  fetch(path: string, init: DshFetchInit): Promise<Response>
  openMux(): Promise<RemoteDshMux>
  close(): void | Promise<void>
}
export interface SecureLinkOptions {
  readonly createPeer?: DirectPeerFactory
  readonly deferDirect?: boolean
  readonly networkProfile?: RemoteNetworkProfile
  readonly role: 'host' | 'controller'
  readonly linkId: string
  readonly hostDeviceId: string
  readonly controllerId: string
  readonly hostPublicKey: string
  readonly controllerPublicKey: string
  readonly acceleration?: NoiseAcceleration | undefined
  readonly localKey: NoiseKeyPair
  readonly reconnectControl?: (signal: AbortSignal) => Promise<{
    connection: SecureLinkConnection; serverNow: () => number; close: () => void
  }>
  readonly closeControl?: () => void
  readonly connection: SecureLinkConnection
  readonly serverNow: () => number
  readonly openCarrier?: (signal: AbortSignal) => Promise<DshCarrier>
  readonly closed: () => void
}

export class SecureDshLink implements RemoteDshLink {
  get hostPublicKey(): string { return this.options.hostPublicKey }
  readonly id: string
  readonly linkId: string
  readonly deviceId: string
  private readonly lifetime = new AbortController()
  readonly signal = this.lifetime.signal
  readonly ready = deferred<RemoteDshLink>()
  private routes?: LinkRoutes
  private get direct() { return this.routes?.current }
  private readonly health = new LinkHealth(
    token => this.send({ kind: 'health.ping', token }),
    () => this.close(true, this.direct?.committed ? 'ENT_REMOTE_DIRECT_LOST' : 'ENT_REMOTE_NETWORK'),
  )
  private readonly writes = new LinkWriteQueue(frame => this.transmit(frame), () => this.close())
  private connectedAt = 0
  private sentBytes = 0
  private receivedBytes = 0
  private wallDeadline = 0
  get transport(): 'relay' | 'p2p' { return this.direct?.sending && this.direct.receiving ? 'p2p' : 'relay' }
  private readonly binding: ControlRecovery
  private data?: RelayChannel
  private readonly noise: NoiseSession
  private state: 'waiting' | 'negotiating' | 'initiated' | 'secure' | 'leased' | 'closed' = 'waiting'
  private tunnel: CarrierTunnel | undefined
  private leaseId: string | undefined
  private leaseDeadline = 0
  private expireTimer: ReturnType<typeof setTimeout> | undefined
  private renewTimer: ReturnType<typeof setInterval> | undefined
  private readonly handshakeTimer: ReturnType<typeof setTimeout>

  constructor(private readonly options: SecureLinkOptions) {
    this.binding = new ControlRecovery(options, code => this.close(false, code))
    this.id = this.linkId = options.linkId
    this.deviceId = options.hostDeviceId
    this.noise = new NoiseSession({ initiator: options.role === 'controller', local: options.localKey, acceleration: options.acceleration,
      remote: decodeKey(options.role === 'host' ? options.controllerPublicKey : options.hostPublicKey),
      prologue: createNoisePrologue(options) })
    this.handshakeTimer = setTimeout(() => this.close(), 15_000)
    unrefTimer(this.handshakeTimer)
    void this.ready.promise.catch(() => {})
  }

  stats(): RemoteLinkStats {
    const active = this.transport === 'p2p'
    const direct = this.options.connection.relayOnly ? 'policy' : !this.routes ? 'unsupported'
      : active ? 'active' : this.direct ? 'probing' : 'cooldown'
    return {
      route: active && this.direct ? this.direct.route : 'relay', direct, rttMs: this.health.rttMs,
      sentBytes: this.sentBytes, receivedBytes: this.receivedBytes, queueDepth: this.writes.depth,
      connectedMs: this.connectedAt ? Math.max(0, Date.now() - this.connectedAt) : 0,
    }
  }

  resume(networkChanged = false, profile?: RemoteNetworkProfile): void {
    if (!this.connectedAt || this.signal.aborted || this.options.role !== 'controller') return
    if (this.expired()) { this.close(true, 'ENT_REMOTE_NETWORK'); return }
    if (networkChanged) this.routes?.networkChanged(profile)
    this.health.resume()
  }

  socketClosed(source: SecureLinkConnection, cause = 'ENT_REMOTE_CLOSED'): void {
    if (this.signal.aborted || source !== this.binding.current) return
    this.lostControl(cause, true)
  }

  hostReconnected(connection: SecureLinkConnection, serverNow: () => number): void {
    if (!this.signal.aborted) this.binding.replaceHost(connection, serverNow)
  }

  private lostControl(code: string, socketClosed: boolean): void {
    const independent = this.transport === 'p2p' || (this.data?.ready && !this.direct?.committed)
    if (code === 'ENT_REMOTE_NETWORK' && this.connectedAt && this.leaseId && !this.expired() && independent) {
      this.binding.detach(this.leaseId, socketClosed)
    } else this.close(false, code)
  }

  start(ticket: string): void {
    this.controlSend(this.request(ticket))
  }

  // A fresh controller may pipeline this immediately behind hello on the same
  // ordered socket. An already registered connection can start directly.
  request(ticket: string): Extract<RemoteControlFrame, { type: 'connect.request' }> {
    if (this.options.role !== 'controller' || this.state !== 'waiting') throw new Error('ENT_REMOTE_HANDSHAKE_ORDER')
    const handshake = encodeBase64(this.noise.writeHandshake())
    const registered = this.options.connection.currentState() === 'READY'
    this.state = registered ? 'initiated' : 'negotiating'
    if (registered) this.prepareRelay()
    return { v: 1, type: 'connect.request', id: remoteFrameId(), ts: Date.now(), payload: {
      linkId: this.linkId, deviceId: this.deviceId, controllerId: this.options.controllerId, ticket, handshake, iceServers: [],
      ...((!registered || this.data) && { splitRelay: true as const }),
    } }
  }

  control(frame: RemoteControlFrame, source = this.options.connection): void {
    if (this.signal.aborted || source !== this.binding.current) return
    if (frame.type === 'error') {
      this.ready.reject(new Error(frame.payload.code))
      this.binding.error(frame.payload.code)
      return
    }
    if (this.state === 'negotiating') {
      if (frame.type !== 'hello.ack' || source.currentState() !== 'READY' ||
          frame.payload.peerRole !== 'controller' || frame.payload.protocolSha256 !== remoteProtocolSha256) {
        this.close(false, 'ENT_REMOTE_PROTOCOL')
        return
      }
      this.state = 'initiated'
      this.prepareRelay()
      return
    }
    if (!('linkId' in frame.payload) || frame.payload.linkId !== this.linkId) return
    try {
      if (this.binding.detached) {
        this.admit()
        if (frame.type === 'connection.resume') this.binding.confirm(frame.payload)
        else if (frame.type === 'connection.resumed') {
          const { leaseId, nextLeaseId, expiresAt } = frame.payload
          this.binding.complete(leaseId, nextLeaseId)
          this.leaseId = nextLeaseId
          this.acceptLease({ leaseId: nextLeaseId, expiresAt })
        } else if (frame.type === 'connect.reject') this.binding.error(frame.payload.code)
        else this.close(false)
        return
      }
      switch (frame.type) {
        case 'relay.attach': case 'relay.ready':
        case 'connection.resume': case 'connection.resume.accept': case 'connection.resumed':
          this.close(false, 'ENT_REMOTE_PROTOCOL'); break
        case 'connect.request': {
          if (this.options.role !== 'host' || this.state !== 'waiting') throw new Error('ENT_REMOTE_HANDSHAKE_ORDER')
          if (this.noise.readHandshake(decodeBase64(frame.payload.handshake, 96)).length) throw new Error('ENT_REMOTE_PROTOCOL')
          const handshake = encodeBase64(this.noise.writeHandshake())
          if (!this.noise.complete) throw new Error('ENT_REMOTE_NOT_SECURE')
          this.state = 'secure'
          this.prepareRelay()
          this.data?.attach(frame.payload.bindingId)
          this.controlSend({ v: 1, type: 'connect.accept', id: remoteFrameId(), ts: Date.now(),
            payload: { linkId: this.linkId, handshake, expiresAt: this.binding.serverNow() + 15_000 } })
          break
        }
        case 'connect.accept':
          if (this.options.role !== 'controller' || this.state !== 'initiated') throw new Error('ENT_REMOTE_HANDSHAKE_ORDER')
          if (this.noise.readHandshake(decodeBase64(frame.payload.handshake, 48)).length || !this.noise.complete) throw new Error('ENT_REMOTE_PROTOCOL')
          this.state = 'secure'
          if (frame.payload.bindingId && !this.data) throw new Error('ENT_REMOTE_PROTOCOL')
          if (this.data) {
            this.data.attach(frame.payload.bindingId)
            break
          }
          this.leaseId = remoteUuid()
          this.controlSend({ v: 1, type: 'connection.lease.acquire', id: remoteFrameId(), ts: Date.now(), payload: { linkId: this.linkId, leaseId: this.leaseId } })
          break
        case 'connect.reject': this.ready.reject(new Error(frame.payload.code)); this.close(); break
        case 'connection.lease.acquire':
          if (this.data || this.state !== 'secure') throw new Error('ENT_REMOTE_PROTOCOL')
          this.acceptLease(frame.payload)
          break
        case 'connection.lease.renew':
          if (this.state !== 'leased') throw new Error('ENT_REMOTE_PROTOCOL')
          this.acceptLease(frame.payload)
          break
        case 'connection.lease.release': this.close(); break
      }
    } catch { this.close() }
  }

  relay(frame: RemoteRelayFrame, source = this.options.connection): void {
    if (source !== this.binding.current) return
    if (frame.kind === 'data' && this.data) { this.close(true, 'ENT_REMOTE_PROTOCOL'); return }
    this.receive(frame, false)
  }

  private receive(frame: RemoteRelayFrame, direct: boolean): void {
    if (frame.linkId !== this.linkId || this.signal.aborted) return
    if (frame.kind === 'close') { this.lostControl(frame.code, false); return }
    try {
      this.admit()
      if (direct !== (this.direct?.receiving ?? false)) throw new Error('ENT_REMOTE_PROTOCOL')
      const message = decodeCarrierFrame(this.noise.decrypt(frame.seq, frame.payload))
      this.receivedBytes += frame.payload.byteLength
      this.health.progress()
      if (message.kind === 'ready') {
        if (this.connectedAt || this.options.role !== 'controller' || this.tunnel === undefined) throw new Error('ENT_REMOTE_PROTOCOL')
        if (message.version !== DSH_CARRIER_VERSION) {
          this.ready.reject(new Error('ENT_REMOTE_DSH_VERSION'))
          this.close()
          return
        }
        if (message.revision !== OWNDSH_CARRIER_REVISION) {
          this.ready.reject(new Error('ENT_REMOTE_PROTOCOL'))
          this.close()
          return
        }
        clearTimeout(this.handshakeTimer)
        this.connectedAt = Date.now()
        this.ready.resolve(this)
        this.health.start()
        this.routes?.start(this.options.deferDirect ?? false)
      } else if ('token' in message) {
        if (message.kind === 'health.ping' && this.options.role === 'host') {
          void this.send({ kind: 'health.pong', token: message.token }).catch(() => this.close())
        } else if (message.kind === 'health.pong' && this.options.role === 'controller') this.health.pong(message.token)
        else throw new Error('ENT_REMOTE_PROTOCOL')
      } else if (!('id' in message)) {
        if (direct || !this.tunnel || this.options.connection.relayOnly) throw new Error('ENT_REMOTE_PROTOCOL')
        if (message.kind !== 'rtc.offer' && !this.routes) throw new Error('ENT_REMOTE_PROTOCOL')
        this.routes?.signal(message)
      } else {
        if (this.tunnel === undefined) throw new Error('ENT_REMOTE_NOT_READY')
        this.tunnel.receive(message)
      }
    } catch { this.close() }
  }

  fetch(path: string, init: DshFetchInit): Promise<Response> {
    this.admit()
    if (!this.tunnel) throw new Error('ENT_REMOTE_NOT_READY')
    return this.tunnel.fetch(path, init)
  }
  openMux(): Promise<RemoteDshMux> {
    this.admit()
    if (!this.tunnel) throw new Error('ENT_REMOTE_NOT_READY')
    return this.tunnel.openMux()
  }
  close(notify = true, code = 'ENT_REMOTE_CLOSED'): void {
    if (this.state === 'closed') return
    this.state = 'closed'
    this.health.close()
    this.writes.close()
    this.routes?.close()
    this.lifetime.abort(new Error(code))
    this.ready.reject(new Error(code === 'ENT_REMOTE_NETWORK' || code === 'ENT_REMOTE_DIRECT_LOST' ? code : 'ENT_REMOTE_CLOSED'))
    clearTimeout(this.handshakeTimer)
    if (this.expireTimer) clearTimeout(this.expireTimer)
    if (this.renewTimer) clearInterval(this.renewTimer)
    const connection = this.binding.current
    if (notify && connection?.currentState() === 'READY') {
      try { void Promise.resolve(connection.sendRelay({ v: 1, kind: 'close', linkId: this.linkId, seq: 0, code: code === 'ENT_REMOTE_DIRECT_LOST' ? code : 'CLIENT_CLOSED' })).catch(() => {}) } catch {}
    }
    this.data?.close()
    this.binding.close()
    this.noise.destroy()
    this.options.closed()
  }

  private controlSend(frame: RemoteControlFrame): void { this.binding.current!.send(frame) }
  private acceptLease(payload: { leaseId: string; expiresAt?: number | undefined }): void {
    if ((this.state !== 'secure' && this.state !== 'leased') || payload.expiresAt === undefined || (this.leaseId !== undefined && this.leaseId !== payload.leaseId)) throw new Error('ENT_REMOTE_LEASE')
    if (this.state === 'leased' && this.expired()) { this.expire(); return }
    const ttl = Math.min(60_000, payload.expiresAt - this.binding.serverNow())
    if (ttl <= 0) throw new Error('ENT_REMOTE_EXPIRED')
    this.leaseId = payload.leaseId
    this.leaseDeadline = performance.now() + ttl
    this.wallDeadline = Date.now() + ttl
    if (this.expireTimer) clearTimeout(this.expireTimer)
    this.expireTimer = setTimeout(() => this.expire(), ttl)
    unrefTimer(this.expireTimer)
    if (this.state === 'leased') return
    this.state = 'leased'
    // The controller's socket may not have received hello.ack at construction.
    // Only instantiate the RTC manager after policy, authentication and lease.
    if (this.options.createPeer && !this.options.connection.relayOnly) {
      this.routes = new LinkRoutes(this.options.role === 'controller', this.options.hostPublicKey, this.options.createPeer,
        frame => this.send(frame), frame => this.receive(frame, true), () => this.close(true, 'ENT_REMOTE_DIRECT_LOST'), this.options.networkProfile)
    }
    if (this.options.role === 'controller') {
      this.tunnel = new CarrierTunnel(frame => this.send(frame), this.signal)
      this.renewTimer = setInterval(() => {
        if (this.binding.detached || !this.leaseId) return
        try { this.admit(); this.controlSend({ v: 1, type: 'connection.lease.renew', id: remoteFrameId(), ts: Date.now(), payload: { linkId: this.linkId, leaseId: this.leaseId } }) }
        catch { this.close() }
      }, 20_000)
      unrefTimer(this.renewTimer)
    }
    if (this.options.role === 'host') void this.startHost().catch(() => this.close())
  }
  private prepareRelay(): void {
    if (this.options.connection.splitRelay) {
      this.data = new RelayChannel(this.linkId, () => this.admit(), lease => this.acceptLease(lease),
        frame => this.receive(frame, false), code => {
          if (code === 'ENT_REMOTE_NETWORK' && this.transport === 'p2p') return
          this.close(code !== 'ENT_REMOTE_NETWORK', code)
        })
      void this.data.prepare(this.options)
    }
  }
  private async startHost(): Promise<void> {
    if (!this.options.openCarrier) throw new Error('ENT_REMOTE_UNAVAILABLE')
    const carrier = await this.options.openCarrier(this.signal)
    if (this.signal.aborted) { carrier.close(); return }
    this.tunnel = new CarrierTunnel(frame => this.send(frame), this.signal, carrier)
    this.admit()
    carrier.signal?.addEventListener('abort', () => this.close(), { once: true })
    if (carrier.signal?.aborted) { this.close(); return }
    await this.send({ kind: 'ready', version: DSH_CARRIER_VERSION, revision: OWNDSH_CARRIER_REVISION })
    clearTimeout(this.handshakeTimer)
    this.connectedAt = Date.now()
    this.ready.resolve(this)
  }
  private expired(): boolean { return this.binding.expired || performance.now() >= this.leaseDeadline || Date.now() >= this.wallDeadline }

  private expire(): void {
    // A timer which fired far past its lease may be the first task after wake.
    // Discard that generation before a new authenticated dial is considered.
    const suspended = Date.now() - this.wallDeadline > 5_000 || this.leaseDeadline - performance.now() > 5_000
    this.close(true, suspended || this.binding.detached ? 'ENT_REMOTE_NETWORK' : 'ENT_REMOTE_CLOSED')
  }
  private admit(): void {
    if (this.state !== 'leased') throw new Error('ENT_REMOTE_LEASE')
    if (this.expired()) { this.expire(); throw new Error('ENT_REMOTE_LEASE') }
    this.signal.throwIfAborted()
  }
  private send(frame: CarrierFrame): Promise<void> {
    const traffic = 'id' in frame ? this.tunnel?.traffic(frame.id) : undefined
    return this.writes.send(frame, priorityOf(frame, traffic))
  }

  private async transmit(frame: CarrierFrame): Promise<void> {
    this.admit()
    const seq = this.noise.sendingCounter()
    const bytes = this.noise.encrypt(encodeCarrierFrame(frame))
    const packet = { v: 1, kind: 'data', linkId: this.linkId, seq, payload: bytes } as const
    if (this.direct?.sending) await this.direct.send(packet, () => this.admit())
    else {
      if (this.data) await this.data.send(packet)
      else await this.options.connection.sendRelay(packet)
      if (frame.kind === 'rtc.switch') await this.direct!.switched()
    }
    this.sentBytes += bytes.byteLength
  }
}

function unrefTimer(timer: unknown): void {
  if (timer !== null && typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') timer.unref()
}
