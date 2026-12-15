import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { session } from './load.mjs'

// RTT is split across the two directions. One qdisc accounts for both.
const profiles = {
  raw:    { chunks: 256 },
  lan:    { chunks: 128, delay: '0.5ms', rate: '1000mbit' },
  wan:    { chunks: 96, delay: '25ms', rate: '100mbit' },
  far:    { chunks: 64, delay: '75ms', rate: '20mbit' },
  weak:   { chunks: 8, delay: '150ms', rate: '1mbit', loss: '5%', depth: 2 },
  jitter: { chunks: 32, delay: '40ms', jitter: '12ms', rate: '20mbit' },
  many:   { chunks: 32, delay: '25ms', rate: '100mbit', pairs: 16 },
  break:  { chunks: 0, delay: '25ms', rate: '100mbit' },
}

function net(...args) {
  assert.equal(process.env.BENCH_ISOLATED, '1')
  return execFileSync('/net/ld-musl-x86_64.so.1', ['--library-path', '/net', '/net/tc', ...args], { encoding: 'utf8' })
}
function reset() {
  if (net('qdisc', 'show', 'dev', 'lo').includes('netem')) net('qdisc', 'del', 'dev', 'lo', 'root')
}
function apply(profile, seed) {
  reset()
  if (!profile.rate) return
  const jitter = profile.jitter ? [profile.jitter] : []
  const loss = profile.loss ? ['loss', 'random', profile.loss] : []
  net('qdisc', 'add', 'dev', 'lo', 'root', 'handle', '1:', 'netem', 'limit', '10000', 'delay', profile.delay, ...jitter,
    ...loss, 'rate', profile.rate, 'seed', String(seed))
  // Variable propagation delay alone should not reorder a train of TCP segments.
  if (profile.jitter) net('qdisc', 'add', 'dev', 'lo', 'parent', '1:1', 'pfifo', 'limit', '10000')
}
function counters() {
  const stat = net('-s', 'qdisc', 'show', 'dev', 'lo')
  const match = stat.match(/Sent (\d+) bytes (\d+) pkt \(dropped (\d+)/)
  assert.ok(match, stat)
  return { shapedBytes: +match[1], packets: +match[2], drops: +match[3] }
}
async function settle(s) {
  const reply = await s.request()
  return { firstMs: s.openMs + reply, socketMs: s.socketMs, openMs: s.openMs }
}
async function interruption(server, variant, link, profile, seed) {
  // A real transient TCP black hole. Never submit a duplicate application request.
  apply({ ...profile, loss: '100%' }, seed)
  const t = performance.now()
  const pending = link.request()
  pending.catch(() => {})
  await delay(1200)
  const blocked = counters()
  assert.ok(blocked.drops > 0)
  apply(profile, seed)
  const restored = performance.now()
  const blackoutMs = restored - t
  await pending
  const afterRestoreMs = performance.now() - restored
  assert.equal(link.snapshot().replies, 2)
  // Measure a fresh WS + Noise + echo separately from product-specific rediscovery.
  link.close()
  const start = performance.now()
  const fresh = await session(server, variant)
  try {
    await fresh.request()
    const newSessionMs = performance.now() - start
    assert.equal(fresh.snapshot().replies, 1)
    return { blackoutMs, blocked, afterRestoreMs, newSessionMs }
  } finally { fresh.close() }
}

async function traffic(s, profile) {
  const depth = profile.depth ?? 8
  const cadence = Math.min(4, depth)
  let next = 0
  const pings = []
  async function pump() {
    while (next < profile.chunks) {
      const index = next++
      const data = s.request(true)
      if (index % cadence === 0) {
        const ping = s.request()
        ping.catch(() => {})
        pings.push(ping)
      }
      await data
    }
  }
  await Promise.all(Array.from({ length: depth }, pump))
  const times = await Promise.all(pings)
  assert.equal(times.length, Math.ceil(profile.chunks / cadence))
  assert.equal(s.snapshot().replies, 1 + profile.chunks + times.length)
  return times
}

export async function measure(server, variant, name, round) {
  const profile = profiles[name], seed = 42391 + round
  assert.ok(profile)
  const warm = await session(server, variant)
  try {
    for (let i = 0; i < 8; i++) await warm.request(i % 2 === 1)
  } finally { warm.close() }
  await delay(25)
  apply(profile, seed)
  const links = []
  try {
    const count = profile.pairs ?? 1
    // ws 'connection' is matched in arrival order. Establish each pair before opening the next.
    for (let i = 0; i < count; i++) links.push(await session(server, variant))
    const [first] = await Promise.all(links.map(settle))
    if (name === 'break') return { ...first, ...await interruption(server, variant, links[0], profile, seed) }
    const beforeBytes = links.reduce((sum, s) => sum + s.snapshot().bytes, 0)
    const before = counters()
    const cpu = process.cpuUsage(), start = performance.now()
    const times = (await Promise.all(links.map(s => traffic(s, profile)))).flat()
    const ms = performance.now() - start, usage = process.cpuUsage(cpu)
    const { maxRSS } = process.resourceUsage()
    const wireBytes = links.reduce((sum, s) => sum + s.snapshot().bytes, 0) - beforeBytes
    const stats = counters()
    const fileBytes = count * profile.chunks * 32768
    const mbps = fileBytes * 8 / ms / 1000
    const drops = stats.drops - before.drops
    const retransmitEvidence = { ...stats, dataDrops: drops, dataPackets: stats.packets - before.packets }
    if (profile.rate) {
      assert.ok(stats.shapedBytes - before.shapedBytes >= wireBytes)
      assert.ok(mbps <= parseFloat(profile.rate) * 1.01)
    }
    return { ...first, count, fileBytes, wireBytes, mbps, ms, cpuMs: (usage.user + usage.system) / 1000,
      maxRSS, ...retransmitEvidence, times }
  } finally {
    for (const s of links) s.close()
    reset()
  }
}
