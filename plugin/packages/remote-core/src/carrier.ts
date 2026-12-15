import { z } from 'zod'
export const DSH_CARRIER_VERSION = '0.3.0-rc.1'
export const OWNDSH_CARRIER_REVISION = 6
export const MAX_REMOTE_UPLOAD_BYTES = 128 * 1024 * 1024
export const CARRIER_CHUNK_BYTES = 32_768
export const CARRIER_WINDOW_BYTES = CARRIER_CHUNK_BYTES * 8
export const MAX_CARRIER_CHANNELS = 32
export const MAX_MUX_STREAMS = 128
export const MAX_MUX_MESSAGE_BYTES = 4 * 1024 * 1024
// Round credit up so a stream of one-byte messages cannot queue unbounded objects.
const CREDIT_UNIT = 1024
const creditCost = (bytes: number) => Math.ceil(bytes / CREDIT_UNIT) * CREDIT_UNIT
const id = z.string().regex(/^[a-z0-9-]{1,64}$/)
const headerNames = ['content-type', 'accept', 'range', 'content-range', 'accept-ranges'] as const
const headers = z.partialRecord(z.enum(headerNames), z.string().max(1024))
const responseHeaders = z.partialRecord(z.enum([...headerNames, 'content-length']), z.string().max(1024))
  .refine(h => h['content-length'] === undefined || /^\d{1,15}$/.test(h['content-length']))
const generation = z.number().int().positive()
const metadata = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['rtc.offer', 'rtc.answer']), generation, sdp: z.string().min(1).max(24_576) }).strict(),
  z.object({ kind: z.literal('rtc.switch'), generation }).strict(),
  z.object({ kind: z.enum(['health.ping', 'health.pong']), token: z.number().int().min(0).max(0xffff_ffff) }).strict(),
  z.object({ kind: z.literal('ready'), version: z.string().min(1).max(64), revision: z.number().int().positive() }).strict(),
  z.object({ kind: z.literal('http.open'), id, wide: z.boolean(), path: z.string().max(8192).startsWith('/api/'), method: z.enum(['GET', 'HEAD', 'POST']), headers }).strict(),
  z.object({ kind: z.literal('http.response'), id, status: z.number().int().min(200).max(599), headers: responseHeaders }).strict(),
  z.object({ kind: z.literal('mux.open'), id }).strict(),
  z.object({ kind: z.literal('mux.ready'), id }).strict(),
  z.object({ kind: z.literal('credit'), id, bytes: z.number().int().positive().multipleOf(CREDIT_UNIT).max(CARRIER_WINDOW_BYTES) }).strict(),
  z.object({ kind: z.literal('end'), id }).strict(),
  z.object({ kind: z.literal('cancel'), id }).strict(),
  z.object({ kind: z.literal('error'), id, code: z.enum(['ENT_REMOTE_DENIED', 'ENT_REMOTE_UNAVAILABLE', 'ENT_REMOTE_LIMIT']) }).strict(),
])
export type CarrierData = { kind: 'data'; id: string; bytes: Uint8Array; last: boolean }
export type ResponseHead = Extract<z.infer<typeof metadata>, { kind: 'http.response' }>
export type CompleteResponse = Omit<ResponseHead, 'kind'> & { kind: 'http.complete'; bytes: Uint8Array }
export type CarrierFrame = z.infer<typeof metadata> | CarrierData | CompleteResponse
export type CarrierHeaders = z.infer<typeof headers>
export type CarrierSender = (frame: CarrierFrame) => Promise<void>

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// Metadata starts with "{". A data record is [last: u8, id length: u8, ASCII id, raw bytes].
export function encodeCarrierFrame(frame: CarrierFrame): Uint8Array {
  if (frame.kind === 'http.complete') {
    const { bytes, ...head } = frame
    if (bytes.length > CARRIER_CHUNK_BYTES) throw new Error('ENT_REMOTE_FRAME_LIMIT')
    const header = encodeCarrierFrame({ ...head, kind: 'http.response' })
    const packet = new Uint8Array(3 + header.length + bytes.length)
    if (packet.length > 65_519) throw new Error('ENT_REMOTE_FRAME_LIMIT')
    packet[0] = 2
    new DataView(packet.buffer).setUint16(1, header.length)
    packet.set(header, 3)
    packet.set(bytes, 3 + header.length)
    return packet
  }
  if (frame.kind === 'data') {
    id.parse(frame.id)
    if (!frame.bytes.length || frame.bytes.length > CARRIER_CHUNK_BYTES) throw new Error('ENT_REMOTE_FRAME_LIMIT')
    const offset = 2 + frame.id.length
    const bytes = new Uint8Array(offset + frame.bytes.length)
    bytes[0] = frame.last ? 1 : 0
    bytes[1] = frame.id.length
    encoder.encodeInto(frame.id, bytes.subarray(2, offset))
    bytes.set(frame.bytes, offset)
    return bytes
  }
  const bytes = encoder.encode(JSON.stringify(metadata.parse(frame)))
  if (bytes.length > 65_519) throw new Error('ENT_REMOTE_FRAME_LIMIT')
  return bytes
}
export function decodeCarrierFrame(bytes: Uint8Array): CarrierFrame {
  if (bytes.length > 65_519) throw new Error('ENT_REMOTE_FRAME_LIMIT')
  if (bytes[0] === 2) {
    if (bytes.length < 4) throw new Error('ENT_REMOTE_PROTOCOL')
    const offset = 3 + new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint16(1)
    if (offset > bytes.length || bytes.length - offset > CARRIER_CHUNK_BYTES) throw new Error('ENT_REMOTE_FRAME_LIMIT')
    const header = metadata.parse(JSON.parse(decoder.decode(bytes.subarray(3, offset))))
    if (header.kind !== 'http.response') throw new Error('ENT_REMOTE_PROTOCOL')
    return { ...header, kind: 'http.complete', bytes: bytes.subarray(offset) }
  }
  if (bytes[0] === 0x7b) return metadata.parse(JSON.parse(decoder.decode(bytes)))
  if ((bytes[0] !== 0 && bytes[0] !== 1) || !bytes[1] || bytes[1] > 64) throw new Error('ENT_REMOTE_PROTOCOL')
  const offset = 2 + bytes[1]
  if (bytes.length <= offset || bytes.length > offset + CARRIER_CHUNK_BYTES) throw new Error('ENT_REMOTE_FRAME_LIMIT')
  return { kind: 'data', last: bytes[0] === 1, id: id.parse(decoder.decode(bytes.subarray(2, offset))), bytes: bytes.subarray(offset) }
}

/** 单消费方流：信用只在消费后返回，网络回调不能无界堆积。 */
export class CarrierPipe {
  private credit: number
  private received = 0
  private consumed = 0
  private queue: { bytes: Uint8Array; last: boolean }[] = []
  private ended = false
  private failure: Error | undefined
  private wakeRead: (() => void) | undefined
  private wakeWrite: (() => void) | undefined
  private writing = false
  private stopped = false
  constructor(readonly id: string, private readonly send: CarrierSender, readonly windowBytes = CARRIER_WINDOW_BYTES) {
    this.credit = windowBytes
  }

  receive(frame: CarrierData): void {
    const bytes = frame.bytes
    const cost = creditCost(bytes.length)
    if (this.ended || !bytes.length || this.received + cost > this.windowBytes) throw new Error('ENT_REMOTE_CREDIT')
    this.received += cost
    this.queue.push({ bytes, last: frame.last })
    this.wakeRead?.()
  }
  replenish(bytes: number): void {
    if (bytes <= 0 || bytes % CREDIT_UNIT || this.credit + bytes > this.windowBytes) throw new Error('ENT_REMOTE_CREDIT')
    this.credit += bytes
    this.wakeWrite?.()
  }
  end(): void { this.ended = true; this.wakeRead?.() }
  abort(error = new Error('ENT_REMOTE_CLOSED')): void {
    this.failure = error
    this.queue.length = 0
    this.wakeRead?.()
    this.wakeWrite?.()
  }
  stopWriting(): void {
    this.stopped = true
    this.wakeWrite?.()
  }
  async write(bytes: Uint8Array, last = true): Promise<void> {
    if (this.writing) throw new Error('ENT_REMOTE_CONCURRENT_WRITE')
    this.writing = true
    try {
      for (let offset = 0; offset < bytes.length;) {
        while (this.credit === 0 && !this.failure && !this.stopped) await new Promise<void>(resolve => { this.wakeWrite = resolve })
        if (this.failure) throw this.failure
        if (this.stopped) throw new Error('ENT_REMOTE_CLOSED')
        const size = Math.min(CARRIER_CHUNK_BYTES, this.credit, bytes.length - offset)
        this.credit -= creditCost(size)
        await this.send({ kind: 'data', id: this.id, bytes: bytes.subarray(offset, offset + size), last: last && offset + size === bytes.length })
        offset += size
      }
    } finally { this.writing = false }
  }
  async *read(): AsyncGenerator<{ bytes: Uint8Array; last: boolean }> {
    while (true) {
      if (this.failure) throw this.failure
      const chunk = this.queue.shift()
      if (chunk !== undefined) {
        yield chunk
        if (this.failure) throw this.failure
        this.consumed += creditCost(chunk.bytes.length)
        if (!this.ended && this.consumed >= this.windowBytes / 4) {
          const bytes = this.consumed
          this.received -= bytes
          this.consumed = 0
          await this.send({ kind: 'credit', id: this.id, bytes })
        }
      } else {
        if (this.ended) return
        await new Promise<void>(resolve => { this.wakeRead = resolve })
      }
    }
  }
  stream(cancel: () => void): ReadableStream<Uint8Array> {
    const iterator = this.read()
    return new ReadableStream({
      async pull(controller) {
        try { const next = await iterator.next(); if (next.done) controller.close(); else controller.enqueue(next.value.bytes) }
        catch (error) { controller.error(error) }
      },
      cancel() { cancel(); void iterator.return(undefined).catch(() => {}) },
    }, { highWaterMark: 0 })
  }
}

export interface Deferred<T> { readonly promise: Promise<T>; resolve(value: T): void; reject(error: Error): void }
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail })
  return { promise, resolve, reject }
}
