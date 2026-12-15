// One probe in flight per controller. Start the deadline before enqueue so a
// completely stalled writer is covered too. Late replies to the last probe
// still count during confirmation, never in the next round.
export class LinkHealth {
  private timer: ReturnType<typeof setTimeout> | undefined
  private pending = new Map<number, number>()
  private sequence = 0
  private closed = false
  private confirmingWake = false
  private lastProgress = -Infinity
  private lastWake = -Infinity
  rttMs: number | null = null

  constructor(private readonly send: (token: number) => Promise<void>, private readonly lost: () => void) {}

  start(): void { this.schedule(1_000, () => this.probe(false)) }

  resume(): void {
    if (this.closed || this.confirmingWake || Date.now() - this.lastWake < 1_000) return
    this.confirmingWake = true
    this.lastWake = Date.now()
    this.pending.clear()
    this.probe(true)
  }

  // Only authenticated Noise payloads count. A slow download may put a
  // response behind ordered data. It cannot mask a dead writer indefinitely.
  progress(): void { this.lastProgress = performance.now() }

  pong(token: number): void {
    const sent = this.pending.get(token)
    if (sent === undefined || this.closed) return
    this.confirmingWake = false
    this.rttMs = Math.max(0, Math.round(performance.now() - sent))
    this.pending.clear()
    this.schedule(15_000, () => this.probe(false))
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
    this.pending.clear()
  }

  private probe(fast: boolean): void {
    if (this.closed) return
    const token = this.sequence = (this.sequence + 1) >>> 0
    this.pending.set(token, performance.now())
    this.schedule(fast ? 2_000 : 10_000, () => {
      if (this.pending.size === 1) this.probe(fast)
      else if (!fast && performance.now() - this.lastProgress < 10_000) {
        this.schedule(10_000, () => this.lost())
      } else this.lost()
    })
    void this.send(token).catch(() => { if (!this.closed) this.lost() })
  }

  private schedule(delay: number, task: () => void): void {
    clearTimeout(this.timer)
    const due = Date.now() + delay
    this.timer = setTimeout(() => {
      if (this.closed) return
      if (!this.confirmingWake && Date.now() - due > 5_000) this.resume()
      else task()
    }, delay)
  }
}
