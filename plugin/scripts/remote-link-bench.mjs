// Run after building contracts and remote-core. Optional arguments are the baseline remote-core/lib/index.js and contracts/lib/remote.js.
// Each run uses real Noise handshakes and encrypted HTTP streams with an in-memory delayed relay.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import * as wire from '../packages/contracts/lib/remote.js'

const current = new URL('../packages/remote-core/lib/index.js', import.meta.url)
const variants = process.argv[2] ? [pathToFileURL(process.argv[2]), current] : [current]
const baseline = process.argv[2] && await import(pathToFileURL(process.argv[3]))
const inputs = process.env.REMOTE_QUEUE_BENCH === '1' ? [
  { count: 8, size: 2 ** 18, rtt: 40, bytesPerMs: 4096 },
] : [
  { count: 1, size: 2 ** 21, rtt: 0 },
  { count: 1, size: 2 ** 20, rtt: 40 },
  { count: 8, size: 2 ** 18, rtt: 40 },
]
const block = Buffer.alloc(2 ** 21)
for (let i = 0; i < block.length; i++) block[i] = (i * 31 + (i >>> 14)) % 251

async function run(module, { count, size, rtt, bytesPerMs }) {
  const { generateNoiseKeyPair, encodeKey, SecureDshLink } = await import(module)
  const codec = module === current ? wire : baseline
  const encode = codec.encodeRemoteRelayFrame ?? JSON.stringify
  const server = generateNoiseKeyPair()
  const client = generateNoiseKeyPair()
  const common = {
    linkId: 'rln_01ARZ3NDEKTSV4RRFFQ69G5FAV', controllerId: 'ctl_01ARZ3NDEKTSV4RRFFQ69G5FAV', hostDeviceId: '1',
    controllerPublicKey: encodeKey(client.publicKey), hostPublicKey: encodeKey(server.publicKey), serverNow: Date.now, closed() {},
  }
  let frames = 0, wireBytes = 0, requests = 0
  const transport = target => ({
    currentState: () => 'READY',
    send(frame) {
      if (frame.type.startsWith('connection.lease.')) {
        const lease = { ...frame, payload: { ...frame.payload, expiresAt: Date.now() + 60_000 } }
        host.control(lease)
        controller.control(lease)
      } else queueMicrotask(() => target().control(frame))
    },
    async sendRelay(frame) {
      const packet = encode(frame)
      frames++
      wireBytes += packet.length
      // Hold each write until the simulated link accepts it. Both directions
      // pay the same serialization cost, independently from propagation.
      if (bytesPerMs && packet.length >= bytesPerMs) await sleep(packet.length / bytesPerMs)
      const deliver = () => target().relay(codec.parseRemoteRelayFrame(typeof packet === 'string' ? JSON.parse(packet) : packet))
      if (rtt) setTimeout(deliver, rtt / 2)
      else queueMicrotask(deliver)
    },
  })
  const host = new SecureDshLink({
    ...common, role: 'host', localKey: server, connection: transport(() => controller),
    openCarrier: async () => ({
      async fetch(path) {
        requests++
        return new Response(block.subarray(0, path === '/api/small' ? 200 : size))
      },
      close() {},
    }),
  })
  const controller = new SecureDshLink({ ...common, role: 'controller', localKey: client, connection: transport(() => host) })
  const timeout = setTimeout(() => controller.close(), 15_000)
  try {
    controller.start('synthetic-ticket'.repeat(2))
    await controller.ready.promise
    frames = wireBytes = 0
    const fetchBytes = async (path, length) => {
      const response = await controller.fetch(path, { method: 'GET', headers: {} })
      assert.equal(response.status, 200)
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.ok(bytes.equals(block.subarray(0, length)))
    }
    const cpu = process.cpuUsage()
    const start = performance.now()
    const transfers = Array.from({ length: count }, () => fetchBytes('/api/file', size))
    const small = (async () => {
      if (rtt) await sleep(bytesPerMs ? rtt * 2 : rtt)
      const before = performance.now()
      await fetchBytes('/api/small', 200)
      return performance.now() - before
    })()
    await Promise.all(transfers)
    const ms = performance.now() - start
    const smallMs = await small
    const usage = process.cpuUsage(cpu)
    assert.equal(requests, count + 1)
    assert.equal(controller.signal.aborted, false)
    return { ms, smallMs, frames, wireBytes, requests, cpuMs: (usage.user + usage.system) / 1000 }
  } finally {
    clearTimeout(timeout)
    controller.close(false)
    host.close(false)
    if (rtt) await sleep(bytesPerMs ? rtt * 2 : rtt)
  }
}
for (const mod of variants) await run(mod, inputs[0])
for (let n = 0; n < 5; n++) {
  for (const input of inputs) {
    for (const mod of n % 2 ? variants.toReversed() : variants) {
      const result = await run(mod, input)
      process.stdout.write(JSON.stringify({ variant: mod === current ? 'current' : 'base', n, ...input, ...result }) + '\n')
    }
  }
}
