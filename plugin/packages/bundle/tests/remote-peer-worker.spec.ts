import { EventEmitter } from 'node:events'
import { deferred } from '@owndsh/remote-core'
import { expect, it, vi } from 'vitest'
import { createIsolatedPeerFactory } from '../src/remote/peer-proxy.js'
import { MAX_QUEUED } from '../src/remote/peer-protocol.js'

const callbacks = () => ({ open: vi.fn(), message: vi.fn(), close: vi.fn() })

it('runs the emitted worker with two ordered peers and preserves caller-owned slices', async () => {
  const factory = createIsolatedPeerFactory([], '127.0.0.1')
  const left = callbacks(), right = callbacks()
  const controller = await factory(left)
  const host = await factory(right)
  try {
    await controller.accept(await host.answer(await controller.offer()))
    await vi.waitFor(() => {
      expect(left.open).toHaveBeenCalledOnce()
      expect(right.open).toHaveBeenCalledOnce()
    }, { timeout: 5000 })
    expect(controller.route).toBe('lan')
    expect(host.route).toBe('lan')
    const packet = new Uint8Array(16_386).fill(22)
    packet[0] = 1
    packet[16_385] = 2
    controller.send(packet.subarray(1, -1))
    controller.send(Uint8Array.of(0, 127, 255))
    host.send(Uint8Array.of(3))
    expect(packet.byteLength).toBe(16_386)
    await vi.waitFor(() => {
      expect(left.message).toHaveBeenCalledOnce()
      expect(right.message).toHaveBeenCalledTimes(2)
      expect(controller.bufferedAmount).toBe(0)
      expect(host.bufferedAmount).toBe(0)
    }, { timeout: 5000 })
    expect(Buffer.from(right.message.mock.calls[0]![0]).equals(Buffer.alloc(16_384, 22))).toBe(true)
    expect(Array.from(right.message.mock.calls[1]![0])).toEqual([0, 127, 255])
    expect(Array.from(left.message.mock.calls[0]![0])).toEqual([3])
  } finally { controller.close(); host.close() }
}, 15_000)

it('cancels an in-progress probe before the worker starts and rejects outstanding negotiation', async () => {
  const abort = new AbortController()
  const events = callbacks()
  const factory = createIsolatedPeerFactory([], '127.0.0.1')
  const peer = await factory(events, abort.signal)
  const offer = peer.offer()
  abort.abort()
  await expect(offer).rejects.toThrow('ENT_REMOTE_CLOSED')
  await expect(factory(events, abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(events.close).not.toHaveBeenCalled()
})

it('bounds in-flight IPC and reports a worker fault just once', async () => {
  const ready = deferred<EventEmitter>()
  class Worker extends EventEmitter {
    constructor() { super(); ready.resolve(this) }
    unref() {}
    postMessage() {}
  }
  vi.doMock('node:worker_threads', () => ({ Worker }))
  try {
    const events = callbacks()
    const peer = await createIsolatedPeerFactory([], '127.0.0.1')(events)
    const worker = await ready.promise
    worker.emit('message', { kind: 'open', route: 'turn' })
    expect(peer.route).toBe('turn')
    for (let i = 0; i < MAX_QUEUED / 16_384; i++) peer.send(new Uint8Array(16_384))
    expect(peer.bufferedAmount).toBe(MAX_QUEUED)
    expect(() => peer.send(Uint8Array.of(1))).toThrow('ENT_REMOTE_LIMIT')
    worker.emit('error', new Error('unavailable'))
    worker.emit('exit', 1)
    expect(events.close).toHaveBeenCalledOnce()
    expect(() => peer.send(Uint8Array.of(1))).toThrow('ENT_REMOTE_CLOSED')
  } finally { vi.doUnmock('node:worker_threads') }
})
