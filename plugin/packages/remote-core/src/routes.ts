import type { RemoteRelayFrame } from '@owndsh/contracts'
import { DirectUpgrade, type DirectPeerFactory, type Negotiation } from './direct.js'

export function remoteNetworkProfile(value: unknown) {
  switch (value) {
    case 'wifi': case 'ethernet': case 'cellular': case 'vpn': return value
    default: return 'unknown' as const
  }
}
export type RemoteNetworkProfile = ReturnType<typeof remoteNetworkProfile>

// Remember a failing path in memory only. An explicit network change invalidates
// the old hint. Never persist SDP, IPs, credentials or user data.
const cooldowns = new Map<string, number>()
const MAX_BACKOFF = 600_000

export class LinkRoutes {
  private generation = 0
  private failures = 0
  private retry: ReturnType<typeof setTimeout> | undefined
  private changeTimer: ReturnType<typeof setTimeout> | undefined
  private lastRestart = -Infinity
  private closed = false
  current: DirectUpgrade | undefined

  constructor(
    private readonly controller: boolean,
    private readonly hostKey: string,
    private readonly factory: DirectPeerFactory,
    private readonly send: (message: Negotiation) => Promise<void>,
    private readonly deliver: (frame: RemoteRelayFrame) => void,
    private readonly lost: () => void,
    private profile: RemoteNetworkProfile = 'unknown',
  ) {}

  private get key(): string { return this.profile + '/' + this.hostKey }

  start(defer: boolean): void {
    const remaining = (cooldowns.get(this.key) ?? 0) - Date.now()
    if (defer) this.backoff()
    else if (remaining > 0) this.schedule(Math.min(remaining, MAX_BACKOFF))
    else this.attempt()
  }

  networkChanged(profile = this.profile): void {
    if (!this.controller || this.closed || this.current?.committed) return
    this.profile = profile
    this.failures = 0
    cooldowns.delete(this.key)
    clearTimeout(this.retry)
    // Coalesce without sliding the deadline. Let a replacement finish its ICE
    // budget even when the browser emits a stream of network quality events.
    if (this.changeTimer !== undefined) return
    const delay = Math.max(250, 12_250 - (performance.now() - this.lastRestart))
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined
      if (this.closed || this.current?.committed) return
      this.current?.close()
      this.current = undefined
      this.lastRestart = performance.now()
      this.attempt()
    }, delay)
  }

  signal(message: Negotiation): void {
    if (message.kind === 'rtc.offer' && !this.controller && message.generation > this.generation && !this.current?.committed) {
      this.current?.close()
      this.generation = message.generation
      this.create().signal(message)
      return
    }
    if (message.generation > this.generation) throw new Error('ENT_REMOTE_PROTOCOL')
    if (message.generation !== this.current?.generation) {
      // A stale answer can be discarded, a switch is an ordered stream boundary.
      if (message.kind === 'rtc.switch') this.lost()
      return
    }
    this.current.signal(message)
  }

  close(): void {
    this.closed = true
    clearTimeout(this.changeTimer)
    clearTimeout(this.retry)
    this.current?.close()
    this.current = undefined
  }

  private attempt(): void {
    if (this.closed || this.current) return
    this.generation++
    this.create().start()
  }

  private create(): DirectUpgrade {
    const candidate = new DirectUpgrade(this.generation, this.controller, this.factory,
      async frame => {
        if (candidate !== this.current) return
        await this.send(frame)
        if (this.controller && frame.kind === 'rtc.switch' && candidate.sending) cooldowns.delete(this.key)
      }, this.deliver, committed => {
        if (this.current !== candidate || this.closed) return
        this.current = undefined
        if (committed) this.lost()
        else if (this.controller && this.changeTimer === undefined) this.backoff()
      })
    this.current = candidate
    return candidate
  }

  private backoff(): void {
    const delay = Math.floor(Math.min(MAX_BACKOFF, 60_000 * 2 ** Math.min(this.failures++, 4)) * (0.8 + Math.random() * 0.2))
    const now = Date.now()
    for (const [key, until] of cooldowns) if (until <= now) cooldowns.delete(key)
    if (cooldowns.size >= 64) cooldowns.delete(cooldowns.keys().next().value!)
    cooldowns.set(this.key, now + delay)
    this.schedule(delay)
  }

  private schedule(delay: number): void {
    clearTimeout(this.retry)
    this.retry = setTimeout(() => this.attempt(), delay)
  }
}
