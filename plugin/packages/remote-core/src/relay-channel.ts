import { encodeRemoteRelayFrame, parseRemoteControlFrame, parseRemoteRelayFrame, remoteProtocolSha256,
  type RemoteControlFrame, type RemoteRelayFrame } from '@owndsh/contracts'
import { remoteFrameId } from './carrier-types.js'
import type { SecureLinkOptions } from './secure-link.js'

export interface RelaySocket {
  send(data: string | Uint8Array<ArrayBuffer>, checkLease?: () => void): void | Promise<void>
  close(code?: number, reason?: string): void
  addEventListener(type: 'message' | 'close' | 'error', listener: (event: { readonly data?: unknown; readonly code?: number }) => void): void
}

const NETWORK = 'ENT_REMOTE_NETWORK'
const PROTOCOL = 'ENT_REMOTE_PROTOCOL'

function closeReason(code?: number): string {
  switch (code) {
    case 1006: case 4503: return NETWORK
    case 4001: case 4003: return 'ENT_AUTH_REQUIRED'
    case 4510: return 'ENT_REMOTE_AUTH_UNAVAILABLE'
    case 1000: return 'ENT_REMOTE_CLOSED'
    default: return PROTOCOL
  }
}

// The encrypted stream has a single socket for its entire lifetime. A new
// control connection may renew its lease but can never restart its sequence.
export class RelayChannel {
  private state: 'opening' | 'attaching' | 'ready' | 'closed' = 'opening'
  private bindingId?: string
  private identity?: Pick<SecureLinkOptions, 'role' | 'hostDeviceId'>
  private readonly lifetime = new AbortController()
  private socket?: RelaySocket
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly linkId: string,
    private readonly checkLease: () => void,
    private readonly attached: (lease: { leaseId: string; expiresAt: number }) => void,
    private readonly receive: (frame: RemoteRelayFrame) => void,
    private readonly lost: (code: string) => void,
  ) {}

  get ready(): boolean { return this.state === 'ready' }

  // Dial in parallel with Noise. A verified handshake permits attachment,
  // but only a paired, leased relay may carry encrypted traffic.
  async prepare({ role, hostDeviceId, connection }: SecureLinkOptions): Promise<void> {
    this.identity = { role, hostDeviceId }
    try {
      if (!connection.openRelay) { this.fail(PROTOCOL); return }
      const socket = await connection.openRelay(this.lifetime.signal)
      if (this.state === 'closed') { socket.close(); return }
      this.socket = socket
      socket.addEventListener('message', event => this.message(event.data))
      socket.addEventListener('close', event => this.fail(closeReason(event.code)))
      socket.addEventListener('error', event => this.fail(event.code === 1002 ? PROTOCOL : NETWORK))
      this.tryAttach()
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      this.fail(code === 'ENT_AUTH_REQUIRED' || code === 'ENT_PERMISSION_DENIED' ? code : NETWORK)
    }
  }

  attach(bindingId: string | undefined): void {
    if (this.state !== 'opening' || this.bindingId || !bindingId) throw new Error(PROTOCOL)
    this.bindingId = bindingId
    this.timer = setTimeout(() => this.fail(NETWORK), 10_000)
    this.tryAttach()
  }

  private tryAttach(): void {
    if (this.state !== 'opening' || !this.socket || !this.bindingId || !this.identity) return
    this.state = 'attaching'
    const frame: RemoteControlFrame = {
      v: 1, type: 'relay.attach', id: remoteFrameId(), ts: Date.now(),
      payload: { role: this.identity.role, deviceId: this.identity.hostDeviceId, linkId: this.linkId,
        bindingId: this.bindingId, protocolSha256: remoteProtocolSha256 },
    }
    void Promise.resolve(this.socket.send(JSON.stringify(frame))).catch(() => this.fail(NETWORK))
  }

  private message(data: unknown): void {
    if (this.state === 'closed') return
    try {
      if (typeof data === 'string') {
        if (data.length > 100_000) throw new Error(PROTOCOL)
        const value: unknown = JSON.parse(data)
        if (value && typeof value === 'object' && 'kind' in value) {
          const frame = parseRemoteRelayFrame(value)
          if (frame.kind !== 'close' || frame.linkId !== this.linkId) throw new Error(PROTOCOL)
          this.fail(frame.code)
          return
        }
        const frame = parseRemoteControlFrame(value)
        if (this.state !== 'attaching' || frame.type !== 'relay.ready' || frame.payload.linkId !== this.linkId) throw new Error(PROTOCOL)
        this.attached(frame.payload)
        this.checkLease()
        clearTimeout(this.timer)
        this.state = 'ready'
        return
      }
      if (!this.ready) throw new Error(PROTOCOL)
      const frame = parseRemoteRelayFrame(data instanceof ArrayBuffer ? new Uint8Array(data) : data)
      if (frame.kind !== 'data' || frame.linkId !== this.linkId) throw new Error(PROTOCOL)
      this.receive(frame)
    } catch { this.fail(PROTOCOL) }
  }

  async send(frame: RemoteRelayFrame): Promise<void> {
    if (!this.ready || !this.socket) throw new Error('ENT_REMOTE_CLOSED')
    const packet = encodeRemoteRelayFrame(frame)
    try { await this.socket.send(packet, this.checkLease) }
    catch (error) { this.fail(NETWORK); throw error }
  }

  private fail(code: string): void {
    if (this.state === 'closed') return
    this.close()
    this.lost(code)
  }

  close(): void {
    if (this.state === 'closed') return
    this.state = 'closed'
    clearTimeout(this.timer)
    this.lifetime.abort()
    this.socket?.close(1000, 'relay closed')
  }
}
