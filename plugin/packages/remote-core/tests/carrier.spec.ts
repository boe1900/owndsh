import { describe, it, expect, vi } from 'vitest'
import { CarrierPipe, CarrierTunnel, CARRIER_WINDOW_BYTES, CARRIER_CHUNK_BYTES, encodeCarrierFrame, decodeCarrierFrame, type CarrierFrame } from '../src/index.js'

describe('carrier v6', () => {
  it('rejects empty, ambiguous and oversized records and preserves offsets', () => {
    const frame = { kind: 'data', id: 'mux-2', last: false, bytes: Uint8Array.of(1, 4, 255, 0) } as const
    const bytes = encodeCarrierFrame(frame)
    expect(decodeCarrierFrame(Uint8Array.of(4, ...bytes, 2).subarray(1, -1))).toEqual(frame)
    for (const bad of [new Uint8Array(), Uint8Array.of(0, 1, 65, 8), Uint8Array.of(2, 1, 97, 8),
      Uint8Array.of(1, 3, 97), Uint8Array.of(1, 1, 97), new TextEncoder().encode(JSON.stringify(frame))]) {
      expect(() => decodeCarrierFrame(bad)).toThrow()
    }
    expect(() => encodeCarrierFrame({ ...frame, bytes: new Uint8Array(CARRIER_CHUNK_BYTES + 1) })).toThrow()
  })

  it('bounds single-byte records and batches credit after consumption, never after end', async () => {
    const send = vi.fn(async (_frame: CarrierFrame) => {})
    const pipe = new CarrierPipe('a', send)
    const chunk = { kind: 'data', id: 'a', bytes: Uint8Array.of(1), last: true } as const
    for (let i = 0; i < CARRIER_WINDOW_BYTES / 1024; i++) pipe.receive(chunk)
    expect(() => pipe.receive(chunk)).toThrow('CREDIT')
    const reader = pipe.read()
    for (let i = 0; i < CARRIER_WINDOW_BYTES / 4096; i++) await reader.next()
    expect(send).not.toHaveBeenCalled()
    await reader.next()
    expect(send).toHaveBeenCalledExactlyOnceWith({ kind: 'credit', id: 'a', bytes: CARRIER_WINDOW_BYTES / 4 })
    pipe.end()
    for await (const _ of reader) { /* drain */ }
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('reserves small windows for late streams and recycles a bulk slot after cancel', async () => {
    const abort = new AbortController()
    const opened: boolean[] = []
    const tunnel = new CarrierTunnel(async frame => {
      if (frame.kind === 'http.open') {
        opened.push(frame.wide)
        tunnel.receive({ kind: 'http.response', id: frame.id, status: 200, headers: {} })
      }
    }, abort.signal)
    const fetch = () => tunnel.fetch('/api/test', { method: 'GET', headers: {} })
    try {
      const responses = await Promise.all(Array.from({ length: 32 }, fetch))
      expect(opened.filter(Boolean)).toHaveLength(8)
      await expect(fetch()).rejects.toThrow('LIMIT')
      await responses[0]!.body!.cancel()
      await fetch()
      expect(opened.at(-1)).toBe(true)
      expect(abort.signal.aborted).toBe(false)
    } finally { abort.abort() }
  })
})

it('allows only decimal response lengths and never trusts a client length', () => {
  const headers = { 'content-length': '42' }
  const response = { kind: 'http.response', status: 206, id: 'a', headers } as const
  expect(decodeCarrierFrame(encodeCarrierFrame(response))).toEqual(response)
  expect(() => encodeCarrierFrame({ ...response, headers: { 'content-length': '12e9' } })).toThrow()
  expect(() => decodeCarrierFrame(new TextEncoder().encode(JSON.stringify({
    kind: 'http.open', id: 'a', method: 'POST', path: '/api/file', wide: true, headers,
  })))).toThrow()
})

it('stops reading a rejected upload immediately and leaves the error response readable', async () => {
  const abort = new AbortController(), cancel = vi.fn()
  let sent = 0, id = ''
  const tunnel = new CarrierTunnel(async frame => {
    if (frame.kind === 'http.open') id = frame.id
    if (frame.kind === 'data' && ++sent === 1) {
      tunnel.receive({ kind: 'http.response', id, status: 413, headers: {} })
      tunnel.receive({ kind: 'data', id, bytes: new TextEncoder().encode('limit'), last: true })
      tunnel.receive({ kind: 'end', id })
    }
  }, abort.signal)
  const body = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(CARRIER_WINDOW_BYTES * 2)) }, cancel,
  })
  try {
    const response = await tunnel.fetch('/api/session/uploadFileBinary?sessionId=one', { method: 'POST', headers: {}, body })
    expect(response.status).toBe(413)
    expect(cancel).toHaveBeenCalledOnce()
    expect(await response.text()).toBe('limit')
    expect(sent).toBe(1)
  } finally { abort.abort() }
})

it('limits bulk credit while ordinary reads are slow and restores it when the route improves', async () => {
  const abort = new AbortController()
  const windows: boolean[] = []
  let elapsed = 900
  vi.useFakeTimers()
  const tunnel = new CarrierTunnel(async frame => {
    if (frame.kind !== 'http.open') return
    windows.push(frame.wide)
    vi.advanceTimersByTime(elapsed)
    tunnel.receive({ kind: 'http.response', id: frame.id, status: 200, headers: {} })
    tunnel.receive({ kind: 'end', id: frame.id })
  }, abort.signal)
  const read = async (path: string) => (await tunnel.fetch(path, { method: 'GET', headers: {} })).text()
  try {
    await read('/api/session/list')
    await read('/api/file')
    elapsed = 40
    await read('/api/session/list')
    await read('/api/file')
    expect(windows).toEqual([true, false, true, true])
  } finally { abort.abort(); vi.useRealTimers() }
})

describe('single-frame HTTP responses', () => {
  function loop(fetch: () => Promise<Response>) {
    const lifetime = new AbortController()
    const frames: string[] = []
    function send(target: CarrierTunnel, frame: CarrierFrame): Promise<void> {
      frames.push(frame.kind)
      target.receive(decodeCarrierFrame(encodeCarrierFrame(frame)))
      return Promise.resolve()
    }
    const client: CarrierTunnel = new CarrierTunnel(frame => send(host, frame), lifetime.signal)
    const host: CarrierTunnel = new CarrierTunnel(frame => send(client, frame), lifetime.signal,
      { fetch, close() {}, async openMux() { throw new Error('unexpected mux') } })
    return { get: () => client.fetch('/api/session/list', { method: 'GET', headers: {} }), frames, lifetime }
  }

  it.each([0, 200, CARRIER_CHUNK_BYTES])('sends a bounded %i-byte GET in exactly two frames and releases slots', async size => {
    const bytes = new Uint8Array(size).fill(197)
    const { get, frames, lifetime } = loop(async () => new Response(bytes, { status: 206, headers: { 'content-type': 'application/octet-stream' } }))
    try {
      for (let i = 0; i < 40; i++) {
        const result = await get()
        expect(result.status).toBe(206)
        expect(result.headers.get('content-type')).toBe('application/octet-stream')
        expect(Buffer.from(await result.arrayBuffer()).equals(bytes)).toBe(true)
        expect(frames.splice(0)).toEqual(['http.open', 'http.complete'])
      }
    } finally { lifetime.abort() }
  })

  it('delivers streaming headers before any bytes and does not lose the pending first read', async () => {
    let writer!: ReadableStreamDefaultController<Uint8Array>
    const { get, frames, lifetime } = loop(async () => new Response(new ReadableStream({ start(c) { writer = c } })))
    try {
      const response = await get()
      expect(frames).toEqual(['http.open', 'http.response'])
      writer.enqueue(Uint8Array.of(65))
      writer.enqueue(Uint8Array.of(66))
      writer.close()
      expect(await response.text()).toBe('AB')
    } finally { lifetime.abort() }
  })

  it('keeps a multi-window body streamed with backpressure', async () => {
    const bytes = new Uint8Array(2 * CARRIER_WINDOW_BYTES + 1).fill(72)
    const { get, frames, lifetime } = loop(async () => new Response(bytes))
    try {
      const result = await get()
      expect(Buffer.from(await result.arrayBuffer()).equals(bytes)).toBe(true)
      expect(frames).toContain('credit')
      expect(frames).not.toContain('http.complete')
    } finally { lifetime.abort() }
  })

  it('validates header schema, offsets, and the one-chunk ceiling on both sides', () => {
    const frame = { kind: 'http.complete', id: 'a', status: 200, headers: {}, bytes: Uint8Array.of(255) } as const
    const encoded = encodeCarrierFrame(frame)
    expect(decodeCarrierFrame(Uint8Array.of(3, ...encoded).subarray(1))).toEqual(frame)
    expect(() => encodeCarrierFrame({ ...frame, bytes: new Uint8Array(CARRIER_CHUNK_BYTES + 1) })).toThrow()
    const large = new Uint8Array(encoded.length + CARRIER_CHUNK_BYTES)
    large.set(encoded)
    expect(() => decodeCarrierFrame(large)).toThrow()
    const wrong = encodeCarrierFrame({ kind: 'cancel', id: 'a' })
    expect(() => decodeCarrierFrame(Uint8Array.of(2, 0, wrong.length, ...wrong))).toThrow()
    expect(() => decodeCarrierFrame(Uint8Array.of(2, 0, 128, 123))).toThrow()
  })
})
