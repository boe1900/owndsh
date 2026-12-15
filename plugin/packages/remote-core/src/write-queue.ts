import { deferred, type CarrierFrame, type Deferred } from './carrier.js'
import { MUX_TRANSFER_PATH_PREFIX } from './mux-transfer.js'

export type Traffic = 'interactive' | 'standard' | 'bulk'
const deferBatch = (globalThis as { setImmediate?: (callback: () => void) => unknown }).setImmediate ?? queueMicrotask
const rank = { interactive: 0, standard: 1, bulk: 2 }
const interactive = new Set([
  '/api/$events/result', '/api/session/cancel', '/api/session/prompt', '/api/session/updateQueue',
  '/api/session/selectModel', '/api/subagents/selectModelByUser', '/api/userQuestions/answer', '/api/actionCards/act',
  '/api/job/kill', '/api/subagents/interruptByUser', '/api/subagents/prompt',
])
const files = new Set([
  '/api/file', '/api/session/uploadFileBinary', '/api/session/attachment', '/api/session.markdown',
  '/api/workspaceFiles/readBytes', '/api/officeKit/render',
])

// Both ends classify the channel from its existing route. No new on-wire
// priority field, and no inspection of prompts, terminal data or file contents.
export function httpTraffic(path: string): Traffic {
  const route = path.split('?', 1)[0]!
  if (interactive.has(route) || route.startsWith('/api/terminal/')) return 'interactive'
  if (files.has(route) || route.startsWith(MUX_TRANSFER_PATH_PREFIX)) return 'bulk'
  return 'standard'
}

export function priorityOf(frame: CarrierFrame, traffic: Traffic = 'standard'): Traffic {
  switch (frame.kind) {
    case 'http.complete': case 'data': return frame.bytes.length > 4096 ? 'bulk' : traffic
    case 'http.open': case 'http.response': case 'end': return traffic
    case 'rtc.offer': case 'rtc.answer': return 'standard'
    default: return 'interactive'
  }
}

interface Write {
  frame: CarrierFrame
  done: Deferred<void>
  priority: Traffic
}

// Choose the next plaintext before allocating a Noise nonce. An interactive
// message can pass unrelated bulk writes, never its own channel or an RTC fence.
export class LinkWriteQueue {
  private readonly pending: Write[] = []
  private running = false
  private passes = 0
  private closed = false

  constructor(private readonly transmit: (frame: CarrierFrame) => Promise<void>, private readonly fail: () => void) {}

  get depth(): number { return this.pending.length + Number(this.running) }

  send(frame: CarrierFrame, priority: Traffic): Promise<void> {
    if (this.closed) return Promise.reject(new Error('ENT_REMOTE_CLOSED'))
    if (this.depth >= 128) {
      this.fail()
      return Promise.reject(new Error('ENT_REMOTE_LIMIT'))
    }
    const done = deferred<void>()
    this.pending.push({ frame, done, priority })
    if (!this.running) {
      this.running = true
      // A WebSocket can deliver another request later in this I/O turn.
      // Delay only a bulk-led batch, before taking a nonce or crossing a switch.
      const start = () => { void this.drain() }
      if (priority === 'bulk') deferBatch(start)
      else queueMicrotask(start)
    }
    return done.promise
  }

  close(): void {
    this.closed = true
    for (const item of this.pending.splice(0)) item.done.reject(new Error('ENT_REMOTE_CLOSED'))
  }

  private take(): Write {
    if (this.pending[0]!.priority !== 'interactive' && this.passes < 4 && this.pending.length > 1) {
      const blocked = new Set<string>()
      let best = 0
      for (const [index, { frame, priority }] of this.pending.entries()) {
        if (frame.kind === 'rtc.switch') break
        if (!('id' in frame) || !blocked.has(frame.id)) {
          if (rank[priority] < rank[this.pending[best]!.priority]) best = index
          if (priority === 'interactive') break
          if ('id' in frame) blocked.add(frame.id)
        }
        // A later open may reuse a window freed by this close.
        if (frame.kind === 'cancel' || frame.kind === 'error') break
      }
      if (best > 0) {
        this.passes++
        return this.pending.splice(best, 1)[0]!
      }
    }
    this.passes = 0
    return this.pending.shift()!
  }

  private async drain(): Promise<void> {
    try {
      let bulkBytes = 0
      while (this.pending.length) {
        if (bulkBytes >= 64 * 1024 && this.pending[0]!.priority === 'bulk') {
          // A resolved WebSocket write can keep a whole backlog in the
          // microtask queue. Let newly readable commands join the next slice.
          await new Promise<void>(resolve => deferBatch(resolve))
          bulkBytes = 0
          if (!this.pending.length) break
        }
        const { frame, done, priority } = this.take()
        if (priority === 'bulk' && (frame.kind === 'data' || frame.kind === 'http.complete')) bulkBytes += frame.bytes.length
        try { await this.transmit(frame); done.resolve() }
        catch (error) {
          done.reject(error instanceof Error ? error : new Error('ENT_REMOTE_CLOSED'))
          this.close()
          this.fail()
          return
        }
      }
    } finally { this.running = false }
  }
}
