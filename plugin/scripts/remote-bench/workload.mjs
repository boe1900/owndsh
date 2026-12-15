import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

// Same verified UTF-8 bodies for both implementations.
let blockSize
function body(index) {
  const size = index < 0 ? 200 : blockSize
  const prefix = String(index) + '/'
  return prefix + 'abcdefghijklmno'.repeat(Math.ceil(size / 15)).slice(prefix.length, size)
}
const received = new Set()
function reply(index) {
  assert.ok(Number.isSafeInteger(index) && !received.has(index))
  received.add(index)
  return body(index)
}

async function trial(setup) {
  received.clear()
  const start = performance.now()
  const stages = {}
  let last = start
  const mark = name => {
    const now = performance.now()
    stages[name] = now - last
    last = now
  }
  const link = await setup.connect(mark)
  mark('readyMs')
  async function read(id) {
    const sent = performance.now()
    const result = await link.request(id)
    assert.equal(result, body(id))
    return performance.now() - sent
  }
  try {
    await read(-1)
    const firstMs = performance.now() - start
    mark('responseMs')
    const idle = []
    for (let i = 0; i < 24; i++) idle.push(await read(-10 - i))
    const before = performance.now()
    const probes = []
    let next = 0
    async function run() {
      while (next < 96) {
        const index = next++
        const request = read(index)
        if (index % 4 === 0) {
          const probe = read(-100 - index)
          probe.catch(() => {})
          probes.push(probe)
        }
        await request
      }
    }
    await Promise.all(Array.from({ length: 8 }, run))
    const mixed = await Promise.all(probes)
    const ms = performance.now() - before
    assert.equal(received.size, 1 + 24 + 96 + 24)
    return { firstMs, stages, legMs: Number(process.env.LEG_MS || 0), idle, mixed, ms, mbps: 96 * blockSize * 8 / ms / 1000, calls: received.size }
  } finally {
    await link.close()
    await delay(350)
  }
}

export async function runTrials(setupOwn, setupRemote, size = 32768) {
  blockSize = size
  const own = await setupOwn(reply)
  let remote
  try {
    remote = await setupRemote(reply)
    for (let n = -1; n < Number(process.env.ROUNDS ?? 6); n++) {
      for (const variant of n % 2 ? ['remote', 'own'] : ['own', 'remote']) {
        const timeout = setTimeout(() => { console.error('trial timed out', n, variant); process.exit(1) }, 45000)
        try {
          const result = await trial(variant === 'own' ? own : remote)
          if (n >= 0) console.log(JSON.stringify({ n, variant, ...result, ok: true }))
        } catch (error) {
          console.log(JSON.stringify({ n, variant, ok: false, calls: received.size }))
          throw error
        } finally { clearTimeout(timeout) }
      }
    }
  } finally { await Promise.all([remote?.stop(), own.stop()]) }
}
