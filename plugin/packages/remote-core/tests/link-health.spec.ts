import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LinkHealth } from '../src/health.js'
import { LinkRoutes } from '../src/routes.js'
import { classifyIceRoute, deferred, type DirectPeer, type DirectPeerEvents } from '../src/index.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('health probes', () => {
  it('accepts a delayed first response during confirmation, rejects replies from older rounds', async () => {
    const lost = vi.fn(), send = vi.fn(async (_token: number) => {})
    const health = new LinkHealth(send, lost)
    health.start()
    await vi.advanceTimersByTimeAsync(11_050)
    expect(send.mock.calls).toEqual([[1], [2]])
    health.pong(1)
    expect(health.rttMs).toBe(10_050)
    await vi.advanceTimersByTimeAsync(15_000)
    health.pong(2)
    await vi.advanceTimersByTimeAsync(19_999)
    expect(lost).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(lost).toHaveBeenCalledOnce()
    health.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('confirms a dead path promptly after sleep and ignores repeated visibility events', async () => {
    const lost = vi.fn(), send = vi.fn(async (_token: number) => {})
    const health = new LinkHealth(send, lost)
    health.start()
    vi.setSystemTime(Date.now() + 20_000)
    await vi.advanceTimersByTimeAsync(1_000)
    for (let i = 0; i < 20; i++) health.resume()
    expect(send).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(3_999)
    expect(lost).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledTimes(2)
    expect(lost).toHaveBeenCalledOnce()
    health.close()
  })

  it('cancels a hung send without another timer or late failure after close', async () => {
    const write = deferred<void>(), lost = vi.fn()
    const health = new LinkHealth(() => write.promise, lost)
    health.resume()
    await vi.advanceTimersByTimeAsync(2_010)
    health.close()
    write.reject(new Error('stale'))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(lost).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('background path selection', () => {
  const peer = (): DirectPeer => ({
    offer: async () => 'offer', answer: async () => 'answer', accept: vi.fn(async () => {}),
    send() {}, close: vi.fn(), bufferedAmount: 0,
  })
  it('ignores stale candidates, bounds probe attempts, reuses the relay until a new network is available', async () => {
    const lost = vi.fn(), send = vi.fn(async () => {})
    const a = peer(), b = peer()
    const events: DirectPeerEvents[] = []
    const manager = new LinkRoutes(true, 'test-host', async ev => { events.push(ev); return events.length === 1 ? a : b }, send, vi.fn(), lost)
    manager.start(false)
    await vi.advanceTimersByTimeAsync(12_001)
    expect(a.close).toHaveBeenCalledOnce()
    expect(manager.current).toBeUndefined()
    expect(lost).not.toHaveBeenCalled()
    expect(events).toHaveLength(1)
    for (let i = 0; i < 10; i++) manager.networkChanged()
    await vi.advanceTimersByTimeAsync(251)
    expect(events).toHaveLength(2)
    manager.signal({ kind: 'rtc.answer', generation: 1, sdp: 'old' })
    events[0]!.close()
    expect(b.accept).not.toHaveBeenCalled()
    manager.signal({ kind: 'rtc.answer', generation: 2, sdp: 'new' })
    expect(b.accept).toHaveBeenCalledExactlyOnceWith('new')
    expect(lost).not.toHaveBeenCalled()
    manager.close()
    expect(b.close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('remembers a failed host across dials but does not suppress other hosts', async () => {
    const dial = vi.fn(async () => { throw new Error('offline') })
    const routes = (key: string) => new LinkRoutes(true, key, dial, async () => {}, vi.fn(), vi.fn())
    const a = routes('failed')
    a.start(false)
    await vi.advanceTimersByTimeAsync(2)
    a.close()
    const b = routes('failed'), c = routes('healthy')
    b.start(false)
    c.start(false)
    expect(dial).toHaveBeenCalledTimes(2)
    c.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dial).toHaveBeenCalledTimes(3)
    b.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retires a candidate that loads after the link closes', async () => {
    const late = deferred<DirectPeer>()
    const manager = new LinkRoutes(true, 'stopped', () => late.promise, async () => {}, vi.fn(), vi.fn())
    manager.start(false)
    manager.close()
    const p = peer()
    late.resolve(p)
    await vi.advanceTimersByTimeAsync(1)
    expect(p.close).toHaveBeenCalledOnce()
  })
})

it('distinguishes TURN, local pairs, overlay paths and unknown candidates without emitting addresses', () => {
  const host = (address: string) => ({ type: 'host', address })
  expect(classifyIceRoute(host('192.168.1.5'), host('192.168.1.7'))).toBe('lan')
  expect(classifyIceRoute(host('100.101.2.3'), host('100.101.2.4'))).toBe('p2p')
  expect(classifyIceRoute(host('fd7a:115c:a1e0::1'), host('fd7a:115c:a1e0::2'))).toBe('p2p')
  expect(classifyIceRoute(host('fe80::1%en1'), host('fe80::2'))).toBe('lan')
  expect(classifyIceRoute(host('192.168.1.5'), { type: 'relay' })).toBe('turn')
  expect(classifyIceRoute({ type: 'unknown' }, { type: 'host' })).toBe('webrtc')
})

it('replaces even a hung probe once on a network change and ignores its late result', async () => {
  const late = deferred<DirectPeer>(), close = vi.fn(), lost = vi.fn(), send = vi.fn(async () => {})
  const signals: AbortSignal[] = []
  const peer = { offer: async () => 'new', answer: async () => '', accept: vi.fn(), close, send() {}, bufferedAmount: 0 }
  const routes = new LinkRoutes(true, 'migrating', async (_, signal) => {
    signals.push(signal!)
    return signals.length === 1 ? late.promise : peer
  }, send, vi.fn(), lost)
  routes.start(false)
  await vi.advanceTimersByTimeAsync(1000)
  for (let i = 0; i < 100; i++) {
    routes.networkChanged('cellular')
    await vi.advanceTimersByTimeAsync(2)
  }
  await vi.advanceTimersByTimeAsync(50)
  expect(signals).toHaveLength(2)
  expect(signals[0]?.aborted).toBe(true)
  late.resolve({ ...peer })
  await vi.advanceTimersByTimeAsync(0)
  expect(close).toHaveBeenCalledOnce()
  expect(send.mock.calls).toEqual([[{ kind: 'rtc.offer', generation: 2, sdp: 'new' }]])
  routes.signal({ kind: 'rtc.answer', generation: 1, sdp: 'late' })
  expect(peer.accept).not.toHaveBeenCalled()
  expect(lost).not.toHaveBeenCalled()
  routes.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('isolates failed paths by coarse network type, without keeping identifiers', async () => {
  const dial = vi.fn(async () => { throw new Error('offline') })
  for (const type of ['wifi', 'wifi', 'ethernet', 'cellular', 'ethernet'] as const) {
    const routes = new LinkRoutes(true, 'same-host', dial, async () => {}, vi.fn(), vi.fn(), type)
    routes.start(false)
    await vi.advanceTimersByTimeAsync(1)
    routes.close()
  }
  expect(dial).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it('protects a switch already in flight and never lets network events postpone a dead path forever', async () => {
  let events!: DirectPeerEvents
  const close = vi.fn(), lost = vi.fn()
  const routes = new LinkRoutes(true, 'barrier', async e => {
    events = e
    return { offer: async () => 'offer', answer: vi.fn(), accept: vi.fn(), close, send() {}, bufferedAmount: 0 }
  }, async () => {}, vi.fn(), lost)
  routes.start(false)
  await vi.advanceTimersByTimeAsync(0)
  routes.networkChanged()
  events.open()
  events.message(Uint8Array.of(2))
  await vi.advanceTimersByTimeAsync(300)
  expect(close).not.toHaveBeenCalled()
  events.message(Uint8Array.of(3))
  routes.signal({ kind: 'rtc.switch', generation: 1 })
  routes.networkChanged()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(close).not.toHaveBeenCalled()
  routes.close()
  const health = new LinkHealth(async () => {}, lost)
  for (let i = 0; i < 4; i++) { health.resume(); await vi.advanceTimersByTimeAsync(1000) }
  expect(lost).toHaveBeenCalledOnce()
  health.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('recovers if only the outbound RTC fence is acknowledged and the inbound fence never arrives', async () => {
  let events!: DirectPeerEvents
  const close = vi.fn(), lost = vi.fn()
  const routes = new LinkRoutes(true, 'half-open', async e => {
    events = e
    return { offer: async () => 'offer', answer: vi.fn(), accept: vi.fn(), close, send() {}, bufferedAmount: 0 }
  }, async () => {}, vi.fn(), lost)
  routes.start(false)
  await vi.advanceTimersByTimeAsync(0)
  events.open()
  events.message(Uint8Array.of(2))
  events.message(Uint8Array.of(3))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(lost).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(routes.current).toBeUndefined()
  routes.close()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps one pending retry under a long storm of network notifications', async () => {
  let live = 0, peak = 0, attempts = 0
  const routes = new LinkRoutes(true, 'storm', (_, signal) => {
    attempts++
    peak = Math.max(peak, ++live)
    return new Promise<DirectPeer>((_, reject) => signal!.addEventListener('abort', () => {
      live--
      reject(new Error('cancelled'))
    }, { once: true }))
  }, async () => {}, vi.fn(), vi.fn())
  routes.start(false)
  for (let i = 0; i < 3600; i++) {
    routes.networkChanged()
    await vi.advanceTimersByTimeAsync(1000)
  }
  expect(attempts).toBeGreaterThan(280)
  expect(attempts).toBeLessThan(300)
  expect(peak).toBe(1)
  routes.close()
  expect(live).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('allows one bounded grace period for authenticated traffic behind a slow response', async () => {
  const lost = vi.fn()
  const health = new LinkHealth(async () => {}, lost)
  health.start()
  await vi.advanceTimersByTimeAsync(19_000)
  health.progress()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(lost).not.toHaveBeenCalled()
  health.progress()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(lost).toHaveBeenCalledOnce()
  health.close()
})
