import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { afterEach, expect, it, vi } from 'vitest'
import { MAX_QUEUED, type NativeRequest } from '../src/remote/peer-protocol.js'

const callbacks = () => ({ open: vi.fn(), message: vi.fn(), close: vi.fn() })
const platform = process.platform + '-' + process.arch
const supported = ['darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64'].includes(platform)
function installed() {
  try {
    const wrtc = createRequire(import.meta.url).resolve('@roamhq/wrtc')
    return !!createRequire(wrtc).resolve('@roamhq/wrtc-' + platform)
  } catch { return false }
}

afterEach(() => {
  vi.doUnmock('node:worker_threads')
  vi.doUnmock('node:child_process')
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.resetModules()
})

it.skipIf(!installed())('exchanges ordered binary slices through two real native subprocesses', async () => {
  const { fork } = await import('node:child_process')
  const start = vi.fn(fork)
  vi.doMock('node:child_process', () => ({ fork: start }))
  const { createIsolatedPeerFactory } = await import('../src/remote/peer-proxy.js')
  const create = createIsolatedPeerFactory([])
  const left = callbacks(), right = callbacks()
  const controller = await create(left)
  const host = await create(right)
  try {
    await controller.accept(await host.answer(await controller.offer()))
    await vi.waitFor(() => {
      expect(left.open).toHaveBeenCalledOnce()
      expect(right.open).toHaveBeenCalledOnce()
    }, { timeout: 5000 })
    expect(start).toHaveBeenCalledTimes(2)
    expect(start.mock.results.every(result => result.value.connected)).toBe(true)
    expect(['lan', 'p2p']).toContain(controller.route)
    expect(['lan', 'p2p']).toContain(host.route)
    const bytes = new Uint8Array(16_386).fill(42)
    for (let i = 0; i < 20; i++) {
      bytes[1] = i
      controller.send(bytes.subarray(1, -1))
    }
    host.send(Uint8Array.of(0, 1, 255))
    await vi.waitFor(() => {
      expect(right.message).toHaveBeenCalledTimes(20)
      expect(left.message).toHaveBeenCalledOnce()
      expect(host.bufferedAmount).toBe(0)
      expect(controller.bufferedAmount).toBe(0)
    }, { timeout: 5000 })
    expect(right.message.mock.calls.map(([data]) => data[0])).toEqual(Array.from({ length: 20 }, (_, i) => i))
    expect(right.message.mock.calls.every(([data]) => data.length === 16_384 && data[16_383] === 42)).toBe(true)
    expect(Array.from(left.message.mock.calls[0]![0])).toEqual([0, 1, 255])
  } finally { controller.close(); host.close() }
}, 15_000)

async function fixture(backend: 'native' | 'worker' = 'native', supportsSubprocess = true) {
  class Native extends EventEmitter {
    send = vi.fn((_message: NativeRequest) => true)
    kill = vi.fn()
    unref() {}
  }
  class Worker extends EventEmitter {
    constructor() { super(); workers.push(this) }
    unref() {}
    postMessage = vi.fn()
  }
  const workers: Worker[] = []
  const child = new Native()
  const fork = vi.fn(() => child)
  vi.doMock('node:child_process', () => ({ fork }))
  vi.doMock('node:worker_threads', () => ({ Worker }))
  const { createIsolatedPeerFactory } = await import('../src/remote/peer-proxy.js')
  const create = createIsolatedPeerFactory([{ urls: 'turn:example.org', username: 'user', credential: 'turn-secret-example' }], undefined, supportsSubprocess)
  const abort = new AbortController()
  const events = callbacks()
  const peer = create(events, abort.signal)
  if (backend === 'native') await vi.waitFor(() => expect(child.send).toHaveBeenCalledOnce())
  else await vi.waitFor(() => expect(workers).toHaveLength(1))
  return { workers, child, fork, create, abort, events, peer }
}

it('uses only a worker when the host cannot spawn subprocesses', async () => {
  const { workers, fork, peer } = await fixture('worker', false)
  const connection = await peer
  expect(fork).not.toHaveBeenCalled()
  connection.close()
  workers.forEach(worker => worker.emit('exit', 0))
})

it.skipIf(!supported)('uses a worker on every Electron connection without launching a second Desktop instance', async () => {
  vi.stubGlobal('process', Object.create(process, {
    versions: { value: { ...process.versions, electron: '44.11.5' } },
  }))
  const { workers, fork, peer, create } = await fixture('worker')
  const first = await peer
  const second = await create(callbacks())
  try {
    expect(fork).not.toHaveBeenCalled()
    expect(workers).toHaveLength(2)
  } finally {
    first.close()
    second.close()
    workers.forEach(worker => worker.emit('exit', 0))
  }
})

it.skipIf(!supported).each(['timeout', 'load error'])('falls back once on native %s without forwarding Host environment', async failure => {
  vi.useFakeTimers()
  const { workers, child, fork, create, events, peer } = await fixture()
  expect(fork).toHaveBeenCalledWith(expect.any(URL), [], expect.objectContaining({
    env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
  }))
  expect(JSON.stringify(fork.mock.calls)).not.toContain('turn-secret-example')
  if (failure === 'timeout') await vi.advanceTimersByTimeAsync(2500)
  else child.emit('error', new Error('unavailable'))
  const first = await peer
  expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  child.emit('close')
  expect(events.close).not.toHaveBeenCalled()
  const second = await create(callbacks())
  expect(workers.length).toBe(2)
  expect(fork).toHaveBeenCalledOnce()
  first.close()
  second.close()
  workers.forEach(worker => worker.emit('exit', 0))
})

it.skipIf(!supported)('aborts startup without reporting loss or starting a fallback worker', async () => {
  const { workers, child, abort, events, peer } = await fixture()
  abort.abort()
  await expect(peer).rejects.toMatchObject({ name: 'AbortError' })
  expect(events.close).not.toHaveBeenCalled()
  expect(child.kill).toHaveBeenCalledOnce()
  expect(workers).toHaveLength(0)
})

it.skipIf(!supported)('bounds IPC plus SCTP and trips the circuit for new peers after a native crash without replay', async () => {
  const { workers, child, fork, events, peer, create } = await fixture()
  child.emit('message', { kind: 'ready' })
  const current = await peer
  child.emit('message', { kind: 'open', route: 'turn' })
  const bytes = new Uint8Array(16_384)
  for (let i = 0; i < MAX_QUEUED / bytes.length; i++) current.send(bytes)
  expect(current.bufferedAmount).toBe(MAX_QUEUED)
  child.emit('message', { kind: 'buffer', consumed: bytes.length, buffered: bytes.length })
  expect(() => current.send(Uint8Array.of(1))).toThrow('ENT_REMOTE_LIMIT')
  child.emit('message', { kind: 'buffer', consumed: 0, buffered: 0 })
  expect(current.bufferedAmount).toBe(MAX_QUEUED - bytes.length)
  child.emit('disconnect')
  child.emit('close')
  expect(events.close).toHaveBeenCalledOnce()
  expect(() => current.send(bytes)).toThrow('ENT_REMOTE_CLOSED')
  expect(workers).toHaveLength(0)
  const next = await create(callbacks())
  expect(fork).toHaveBeenCalledOnce()
  expect(workers).toHaveLength(1)
  expect(workers[0]!.postMessage).not.toHaveBeenCalled()
  next.close()
  workers[0]!.emit('exit', 0)
})

it.skipIf(!installed()).each(['offer', 'answer'])('interoperates with werift when native peers %s', async role => {
  const { createNodePeerFactory } = await import('../src/remote/transport-adapters.js')
  const { createIsolatedPeerFactory } = await import('../src/remote/peer-proxy.js')
  const left = callbacks(), right = callbacks()
  const native = await createIsolatedPeerFactory([])(left)
  const software = await createNodePeerFactory([])(right)
  try {
    const [controller, host] = role === 'offer' ? [native, software] : [software, native]
    await controller.accept(await host.answer(await controller.offer()))
    await vi.waitFor(() => {
      expect(left.open).toHaveBeenCalledOnce()
      expect(right.open).toHaveBeenCalledOnce()
    }, { timeout: 5000 })
    native.send(Uint8Array.of(1))
    software.send(Uint8Array.of(2))
    await vi.waitFor(() => {
      expect(Array.from(left.message.mock.calls[0]![0])).toEqual([2])
      expect(Array.from(right.message.mock.calls[0]![0])).toEqual([1])
    }, { timeout: 5000 })
  } finally { native.close(); software.close() }
}, 15_000)
