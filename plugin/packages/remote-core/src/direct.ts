import { SendWindow } from './send-window.js'
import { encodeRemoteRelayFrame, parseRemoteRelayFrame, type RemoteRelayFrame } from '@owndsh/contracts'
import { deferred, type CarrierFrame } from './carrier.js'

export interface DirectPeerEvents {
  open(): void
  message(bytes: Uint8Array): void
  close(): void
}

export interface DirectPeer {
  offer(): Promise<string>
  answer(offer: string): Promise<string>
  accept(answer: string): Promise<void>
  send(bytes: Uint8Array): void
  readonly bufferedAmount: number
  readonly route?: 'lan' | 'p2p' | 'turn' | 'webrtc'
  close(): void
}
export type DirectPeerFactory = (events: DirectPeerEvents, signal?: AbortSignal) => Promise<DirectPeer>

export type Negotiation = Extract<CarrierFrame, { kind: 'rtc.offer' | 'rtc.answer' | 'rtc.switch' }>
const PING = 1, PONG = 2, ACK = 3

// Each direction has one ordered Noise stream. The final relay record is a fence:
// the sender waits for its acknowledgement on RTC before writing the next nonce.
export class DirectUpgrade {
  private readonly lifetime = new AbortController()
  private readonly window = new SendWindow()
  private peer?: DirectPeer
  private started = false
  private stopped = false
  private answered = false
  private switching = false
  private readonly ack = deferred<void>()
  private deadline?: ReturnType<typeof setTimeout>
  private opened = false
  private earlyPing = false
  private waiting = false
  get committed(): boolean { return this.switching || this.receiving }
  get route() { return this.peer?.route ?? 'webrtc' }
  sending = false
  receiving = false

  constructor(
    readonly generation: number,
    private readonly controller: boolean,
    private readonly factory: DirectPeerFactory,
    private readonly negotiate: (message: Negotiation) => Promise<void>,
    private readonly deliver: (frame: RemoteRelayFrame) => void,
    private readonly lost: (committed: boolean) => void,
  ) {
    void this.ack.promise.catch(() => {})
  }

  start(offer?: string): void {
    if (this.stopped || this.started) return
    this.started = true
    this.deadline = setTimeout(() => this.fail(), 12_000)
    void this.setup(offer).catch(() => this.fail())
  }
  private async setup(offer?: string): Promise<void> {
    const peer = await this.factory({
      open: () => {
        if (this.stopped || this.opened) return
        this.opened = true
        if (this.earlyPing) this.sendControl(PONG)
        this.probe()
      },
      message: bytes => { if (!this.stopped) this.receive(bytes) },
      close: () => this.fail(),
    }, this.lifetime.signal)
    if (this.stopped) { peer.close(); return }
    this.peer = peer
    const sdp = offer === undefined ? await peer.offer() : await peer.answer(offer)
    if (this.stopped) return
    if (!sdp || sdp.length > 24_576 || new TextEncoder().encode(JSON.stringify(sdp)).length > 64_000) { this.fail(); return }
    await this.negotiate({ kind: this.controller ? 'rtc.offer' : 'rtc.answer', generation: this.generation, sdp })
  }

  signal(message: Negotiation): void {
    if (message.kind === 'rtc.offer' && !this.controller && !this.started) {
      this.start(message.sdp)
    } else if (message.kind === 'rtc.answer' && this.controller && !this.answered && this.peer) {
      this.answered = true
      if (!this.stopped) void this.peer.accept(message.sdp).catch(() => this.fail())
    } else if (message.kind === 'rtc.switch' && this.peer && !this.stopped && !this.receiving) {
      this.receiving = true
      this.sendControl(ACK)
      if (this.sending) clearTimeout(this.deadline)
    } else throw new Error('ENT_REMOTE_PROTOCOL')
  }

  private sendControl(code: number): void {
    if (!this.peer || this.stopped) return
    try { this.peer.send(Uint8Array.of(code)) } catch { this.fail() }
  }
  private probe(): void {
    if (this.waiting) { this.fail(); return }
    this.waiting = true
    this.sendControl(PING)
  }
  private receive(bytes: Uint8Array): void {
    if (bytes.length === 1) {
      if (bytes[0] === PING) {
        // Some SCTP implementations deliver the peer's first packet before local onopen.
        if (this.opened) this.sendControl(PONG)
        else this.earlyPing = true
        return
      }
      if (bytes[0] === PONG && this.waiting) {
        this.waiting = false
        if (!this.switching) {
          this.switching = true
          clearTimeout(this.deadline)
          this.deadline = setTimeout(() => this.fail(), 10_000)
          void this.negotiate({ kind: 'rtc.switch', generation: this.generation }).catch(() => this.fail())
        }
        return
      }
      if (bytes[0] === ACK && this.switching && !this.sending) {
        this.sending = true
        this.ack.resolve()
        // ACK unlocks our writer. Keep the timeout until the reverse path
        // also crosses its fence, even when ordinary pings still succeed.
        if (this.receiving) clearTimeout(this.deadline)
        return
      }
    } else if (this.receiving) {
      try { this.deliver(parseRemoteRelayFrame(bytes)); return } catch {}
    }
    this.fail()
  }
  switched(): Promise<void> { return this.ack.promise }

  async send(frame: RemoteRelayFrame, checkLease: () => void): Promise<void> {
    const peer = this.peer
    if (!peer || this.stopped) throw new Error('ENT_REMOTE_CLOSED')
    const packet = encodeRemoteRelayFrame(frame)
    if (typeof packet === 'string') throw new Error('ENT_REMOTE_PROTOCOL')
    const limit = this.window.allowance(packet.length)
    if (peer.bufferedAmount > limit) {
      const started = performance.now()
      let lastDrain = started
      let lowest = peer.bufferedAmount
      while (!this.stopped && peer.bufferedAmount > limit) {
        const now = performance.now()
        if (peer.bufferedAmount < lowest) { lastDrain = now; lowest = peer.bufferedAmount }
        if (now - lastDrain >= 15_000 || now - started >= 30_000) { this.fail(); break }
        await new Promise(resolve => setTimeout(resolve, now - lastDrain < 100 ? 10 : 100))
      }
      this.window.drained(performance.now() - started)
    }
    if (this.stopped) throw new Error('ENT_REMOTE_CLOSED')
    checkLease()
    try { peer.send(packet) } catch (error) { this.fail(); throw error }
  }

  private fail(): void {
    if (this.stopped) return
    this.close()
    this.lost(this.committed)
  }
  close(): void {
    if (this.stopped) return
    this.stopped = true
    this.lifetime.abort()
    clearTimeout(this.deadline)
    this.ack.reject(new Error('ENT_REMOTE_CLOSED'))
    this.peer?.close()
  }
}
