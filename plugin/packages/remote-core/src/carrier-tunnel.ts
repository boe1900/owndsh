import { httpTraffic, type Traffic } from './write-queue.js'
import { deferred, type Deferred, CarrierPipe, CARRIER_CHUNK_BYTES, CARRIER_WINDOW_BYTES, MAX_CARRIER_CHANNELS, MAX_MUX_MESSAGE_BYTES, type CarrierFrame, type CarrierSender, type ResponseHead, type CompleteResponse } from './carrier.js'
import { dshPath, safeHeaders, safeResponseHeaders, remoteUuid, type DshCarrier, type DshFetchInit, type RemoteDshMux } from './carrier-types.js'
import { receiveMuxTransfers } from './mux-transfer.js'

// 8 bulk HTTP windows, 1 mux window and 23 small windows fit below the relay's 4 MiB backlog.
const MAX_WIDE_HTTP = 8
type ResponseFrame = ResponseHead | CompleteResponse | Extract<CarrierFrame, { kind: 'mux.ready' }>
interface Channel {
  readonly simple: boolean
  readonly traffic: Traffic
  readonly upload: AbortController
  readonly pipe: CarrierPipe
  readonly mode: 'mux' | 'wide' | 'small'
  readonly abort: AbortController
  readonly response: Deferred<ResponseFrame>
  cleanup(): void
}
export class CarrierTunnel {
  private readonly channels = new Map<string, Channel>()
  private hostMux: string | undefined
  private limitBulkUntil = 0
  constructor(private readonly sender: CarrierSender, private readonly signal: AbortSignal, private readonly carrier?: DshCarrier) {
    signal.addEventListener('abort', () => {
      for (const channel of this.channels.values()) { channel.abort.abort(); channel.pipe.abort(); channel.response.reject(new Error('ENT_REMOTE_CLOSED')); channel.cleanup() }
      this.channels.clear()
      carrier?.close()
    }, { once: true })
  }

  receive(frame: CarrierFrame): void {
    this.signal.throwIfAborted()
    if (!('id' in frame)) throw new Error('ENT_REMOTE_PROTOCOL')
    if (frame.kind === 'http.open' || frame.kind === 'mux.open') {
      if (!this.carrier) throw new Error('ENT_REMOTE_DIRECTION')
      const channel = this.add(frame.id, frame.kind === 'mux.open' ? 'mux' : frame.wide ? 'wide' : 'small',
        frame.kind === 'mux.open' ? 'interactive' : httpTraffic(frame.path), frame.kind === 'http.open' && frame.method !== 'POST')
      void this.serve(frame, channel).catch(() => {
        if (this.signal.aborted || channel.abort.signal.aborted) return
        void this.send({ kind: 'error', id: frame.id, code: 'ENT_REMOTE_DENIED' }).finally(() => this.remove(frame.id)).catch(() => {})
      })
      return
    }
    const channel = this.channels.get(frame.id)
    if (!channel) return
    switch (frame.kind) {
      case 'data': channel.pipe.receive(frame); break
      case 'credit': channel.pipe.replenish(frame.bytes); break
      case 'end': channel.pipe.end(); break
      case 'cancel': this.remove(frame.id); break
      case 'error': channel.response.reject(new Error(frame.code)); this.remove(frame.id); break
      case 'http.complete':
        if (this.carrier || !channel.simple) throw new Error('ENT_REMOTE_DIRECTION')
        channel.response.resolve(frame)
        break
      case 'http.response': case 'mux.ready':
        if (this.carrier) throw new Error('ENT_REMOTE_DIRECTION')
        if (frame.kind === 'http.response' && frame.status >= 400) {
          channel.upload.abort()
          channel.pipe.stopWriting()
        }
        channel.response.resolve(frame); break
    }
  }

  async fetch(path: string, init: DshFetchInit): Promise<Response> {
    this.signal.throwIfAborted()
    init.signal?.throwIfAborted()
    dshPath(path)
    if (init.method !== 'GET' && init.method !== 'HEAD' && init.method !== 'POST') throw new Error('ENT_REMOTE_DENIED')
    if (init.body && init.method !== 'POST') throw new Error('ENT_REMOTE_DENIED')
    const started = performance.now()
    const traffic = httpTraffic(path)
    // On a slow route a full 256 KiB of ordered data can block heartbeats.
    // Request the existing one-chunk window for subsequent file transfers.
    const wide = (traffic !== 'bulk' || started >= this.limitBulkUntil) && this.hasWideWindow()
    const channel = this.add(remoteUuid(), wide ? 'wide' : 'small', traffic, init.method !== 'POST')
    const id = channel.pipe.id
    this.bindAbort(id, channel, init.signal)
    try {
      await this.send({ kind: 'http.open', id, wide, path, method: init.method, headers: safeHeaders(new Headers(init.headers)) })
      if (!channel.simple) void this.sendBody(channel, init.body, AbortSignal.any([channel.abort.signal, channel.upload.signal]))
        .catch(() => { if (!channel.upload.signal.aborted) this.cancel(id) })
      const frame = await channel.response.promise
      if (frame.kind === 'mux.ready') throw new Error('ENT_REMOTE_PROTOCOL')
      if (traffic !== 'bulk' && init.method === 'GET') {
        const elapsed = performance.now() - started
        if (elapsed > 450) this.limitBulkUntil = performance.now() + 30_000
        else if (elapsed < 250) this.limitBulkUntil = 0
      }
      const empty = init.method === 'HEAD' || frame.status === 204 || frame.status === 205 || frame.status === 304
      if (frame.kind === 'http.complete') {
        this.remove(id)
        return new Response(empty ? null : frame.bytes.slice(), { status: frame.status, headers: frame.headers })
      }
      const body = this.responseBody(channel)
      if (empty) {
        await body.cancel(); return new Response(null, { status: frame.status, headers: frame.headers })
      }
      return new Response(body, { status: frame.status, headers: frame.headers })
    } catch (error) { this.cancel(id); throw error }
  }

  async openMux(): Promise<RemoteDshMux> {
    const channel = this.add(remoteUuid(), 'mux', 'interactive')
    const id = channel.pipe.id
    await this.send({ kind: 'mux.open', id })
    const frame = await channel.response.promise
    if (frame.kind !== 'mux.ready') { this.cancel(id); throw new Error('ENT_REMOTE_PROTOCOL') }
    let pending = 0
    let tail = Promise.resolve()
    return receiveMuxTransfers({
      send: text => {
        const bytes = new TextEncoder().encode(text)
        if (!bytes.length || pending + bytes.length > MAX_MUX_MESSAGE_BYTES) return Promise.reject(new Error('ENT_REMOTE_LIMIT'))
        pending += bytes.length
        const task = tail.then(() => channel.pipe.write(bytes))
        tail = task.catch(() => {})
        return task.finally(() => { pending -= bytes.length })
      },
      messages: muxMessages(channel.pipe, () => this.cancel(id)),
      close: () => this.cancel(id),
    }, channel.abort.signal, (path, signal) => this.fetch(path, { method: 'GET', headers: {}, signal }))
  }

  private send(frame: CarrierFrame): Promise<void> { this.signal.throwIfAborted(); return this.sender(frame) }

  traffic(id: string): Traffic | undefined { return this.channels.get(id)?.traffic }
  private hasWideWindow(): boolean {
    let used = 0
    for (const channel of this.channels.values()) if (channel.mode === 'wide') used++
    return used < MAX_WIDE_HTTP
  }
  private add(id: string, mode: 'wide' | 'small' | 'mux', traffic: Traffic, simple = false): Channel {
    this.signal.throwIfAborted()
    if (this.channels.size >= MAX_CARRIER_CHANNELS || this.channels.has(id) || (mode === 'wide' && !this.hasWideWindow())) throw new Error('ENT_REMOTE_LIMIT')
    const response = deferred<ResponseFrame>()
    void response.promise.catch(() => {})
    const pipe = new CarrierPipe(id, frame => this.send(frame), mode === 'small' ? CARRIER_CHUNK_BYTES : CARRIER_WINDOW_BYTES)
    const channel = { pipe, mode, traffic, simple, upload: new AbortController(), abort: new AbortController(), response, cleanup() {} }
    this.channels.set(id, channel)
    return channel
  }
  private bindAbort(id: string, channel: Channel, signal?: AbortSignal): void {
    if (!signal) return
    const abort = () => this.cancel(id)
    signal.addEventListener('abort', abort, { once: true })
    channel.cleanup = () => signal.removeEventListener('abort', abort)
    if (signal.aborted) abort()
  }
  private remove(id: string): void {
    const channel = this.channels.get(id)
    if (!channel) return
    this.channels.delete(id)
    channel.abort.abort()
    channel.pipe.abort()
    channel.response.reject(new Error('ENT_REMOTE_CLOSED'))
    channel.cleanup()
  }
  private cancel(id: string): void {
    if (!this.channels.has(id)) return
    if (!this.signal.aborted) void this.send({ kind: 'cancel', id }).catch(() => {})
    this.remove(id)
  }
  private responseBody(channel: Channel): ReadableStream<Uint8Array> {
    const reader = channel.pipe.read()
    return new ReadableStream({
      pull: async controller => {
        try {
          const next = await reader.next()
          if (next.done) { controller.close(); this.cancel(channel.pipe.id) }
          else controller.enqueue(next.value.bytes)
        } catch (error) { controller.error(error); this.cancel(channel.pipe.id) }
      },
      cancel: () => { this.cancel(channel.pipe.id); void reader.return(undefined).catch(() => {}) },
    }, { highWaterMark: 0 })
  }
  private async sendBody(channel: Channel, body?: ReadableStream<Uint8Array>, signal = channel.abort.signal, head?: ResponseHead): Promise<void> {
    const id = channel.pipe.id
    if (body) {
      const reader = body.getReader()
      const abort = () => { void reader.cancel().catch(() => {}) }
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
      try {
        // Only coalesce a complete, already buffered response. Never hold
        // streaming headers waiting for a producer, or read a chunk twice.
        let next = reader.read()
        if (head) {
          let closed = false
          void reader.closed.then(() => { closed = true }, () => {})
          // A non-streaming Response may enqueue its data in the first pull microtask.
          await Promise.resolve()
          const first = await Promise.race([next, undefined])
          signal.throwIfAborted()
          if (first && (first.done || (closed && first.value.length <= CARRIER_CHUNK_BYTES))) {
            await this.send({ ...head, kind: 'http.complete', bytes: first.value ?? new Uint8Array() })
            this.remove(id)
            return
          }
          await this.send(head)
        }
        while (!signal.aborted) {
          const part = await next
          if (part.done) break
          await channel.pipe.write(part.value)
          if (!signal.aborted) next = reader.read()
        }
      } finally { signal.removeEventListener('abort', abort); reader.releaseLock() }
    } else if (head) {
      await this.send({ ...head, kind: 'http.complete', bytes: new Uint8Array() })
      this.remove(id)
      return
    }
    signal.throwIfAborted()
    await this.send({ kind: 'end', id })
  }
  private async serve(frame: Extract<CarrierFrame, { kind: 'http.open' | 'mux.open' }>, channel: Channel): Promise<void> {
    const carrier = this.carrier
    if (!carrier) throw new Error('ENT_REMOTE_DIRECTION')
    const signal = AbortSignal.any([this.signal, channel.abort.signal])
    if (frame.kind === 'http.open') {
      const response = await carrier.fetch(frame.path, { method: frame.method, headers: frame.headers, signal,
        ...(frame.method === 'POST' ? { body: channel.pipe.stream(() => this.cancel(frame.id)) } : {}) })
      signal.throwIfAborted()
      const head: ResponseHead = { kind: 'http.response', id: frame.id, status: response.status, headers: safeResponseHeaders(response.headers) }
      if (!channel.simple) await this.send(head)
      await this.sendBody(channel, response.body ?? undefined, signal, channel.simple ? head : undefined)
    } else {
      if (this.hostMux !== undefined) throw new Error('ENT_REMOTE_MUX_BUSY')
      this.hostMux = frame.id
      const mux = await carrier.openMux()
      if (signal.aborted) { await mux.close(); return }
      signal.addEventListener('abort', () => { void mux.close() }, { once: true })
      await this.send({ kind: 'mux.ready', id: frame.id })
      try {
        await Promise.all([
          (async () => { for await (const text of muxMessages(channel.pipe)) await mux.send(text) })(),
          (async () => { for await (const text of mux.messages) { const bytes = new TextEncoder().encode(text); if (bytes.length > MAX_MUX_MESSAGE_BYTES) throw new Error('ENT_REMOTE_LIMIT'); await channel.pipe.write(bytes) } })(),
        ])
      } finally { void mux.close(); this.cancel(frame.id) }
    }
  }
}

async function* muxMessages(pipe: CarrierPipe, close?: () => void): AsyncGenerator<string> {
  let pieces: Uint8Array[] = []
  let length = 0
  try {
    for await (const chunk of pipe.read()) {
      length += chunk.bytes.length
      if (length > MAX_MUX_MESSAGE_BYTES) throw new Error('ENT_REMOTE_LIMIT')
      pieces.push(chunk.bytes)
      if (chunk.last) {
        const bytes = pieces.length === 1 ? chunk.bytes : new Uint8Array(length)
        if (pieces.length > 1) {
          let offset = 0
          for (const piece of pieces) { bytes.set(piece, offset); offset += piece.length }
        }
        pieces = []; length = 0
        yield new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      }
    }
    if (length !== 0) throw new Error('ENT_REMOTE_TRUNCATED')
  } finally { close?.() }
}
