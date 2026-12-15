// Bound bytes already handed off to ordered WebSocket/SCTP queues. Measure
// only actual backpressure waits, so an idle tab does not look like a slow path.
const MIN = 96 * 1024
const MAX = 512 * 1024
const STEP = 32 * 1024

export class SendWindow {
  private bytes = 192 * 1024

  allowance(packetBytes: number): number {
    // Keep room for a small write behind bulk data on a congested link.
    return Math.min(MAX, this.bytes + (packetBytes < 8192 ? STEP : 0)) - packetBytes
  }

  drained(waitMs: number): void {
    if (waitMs >= 75) this.bytes = Math.max(MIN, Math.floor(this.bytes / 2))
    else if (waitMs < 25) this.bytes = Math.min(MAX, this.bytes + STEP)
  }
}
