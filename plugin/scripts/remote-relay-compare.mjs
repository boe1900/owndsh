// Usage: node scripts/remote-relay-compare.mjs /path/to/built/ds-harness-remote
// Actual Noise and relay codecs on two clients. The blind forwarder models
// neither gateway's business logic. No user data, external traffic or credentials.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { nodeNoise } from '../packages/bundle/src/remote/node-noise.ts'
import * as core from '../packages/remote-core/lib/index.js'
import * as wire from '../packages/contracts/lib/remote.js'

const { WebSocket, WebSocketServer } = createRequire(new URL('../packages/bundle/package.json', import.meta.url))('ws')
const upstream = name => import(pathToFileURL(resolve(process.argv[2], 'packages', name, 'dist/index.js')))
const [remote, protocol] = await Promise.all([upstream('crypto'), upstream('protocol')])
const connectionId = '0198abc8-1001-7abc-8123-123456789abc'
const targetDeviceId = '0198abc8-2001-7abc-8123-123456789abc'
const clientId = '0198abc8-3001-7abc-8123-123456789abc'
const linkId = 'rln_01ARZ3NDEKTSV4RRFFQ69G5FAV'

function makeCodec(name) {
  const own = name === 'owndsh'
  const a = core.generateNoiseKeyPair(), b = core.generateNoiseKeyPair()
  const prologue = own ? core.createNoisePrologue({
    linkId, hostDeviceId: targetDeviceId, controllerId: clientId,
    controllerPublicKey: core.encodeKey(a.publicKey), hostPublicKey: core.encodeKey(b.publicKey),
  }) : remote.createNoisePrologue(connectionId, targetDeviceId, clientId)
  const make = (local, peer, initiator) => own
    ? new core.NoiseSession({ acceleration: nodeNoise, local, initiator, remote: peer.publicKey, prologue })
    : new remote.NoiseIkSession({
      role: initiator ? 'initiator' : 'responder', prologue, localPrivateKey: core.encodeKey(local.secretKey),
      localPublicKey: core.encodeKey(local.publicKey), remotePublicKey: core.encodeKey(peer.publicKey),
    })
  const tx = make(a, b, true), rx = make(b, a, false)
  rx.readHandshake(tx.writeHandshake())
  tx.readHandshake(rx.writeHandshake())
  assert.ok(tx.complete && rx.complete)
  return {
    encode(plain, seq) {
      const payload = tx.encrypt(plain)
      if (own) return wire.encodeRemoteRelayFrame({ v: 1, kind: 'data', linkId, seq, payload })
      return protocol.encodeRelayDataFrame(protocol.createRelayDataFrame('relay', {
        connectionId, targetDeviceId, counter: seq, ciphertext: protocol.toBase64Url(payload),
      }))
    },
    decode(data, seq) {
      if (own) {
        const frame = wire.parseRemoteRelayFrame(data)
        assert.equal(frame.seq, seq)
        return rx.decrypt(seq, frame.payload)
      }
      const frame = protocol.decodeRelayDataFrame(data.toString('utf8')).payload
      assert.equal(frame.counter, seq)
      return rx.decrypt(protocol.fromBase64Url(frame.ciphertext))
    },
    destroy() { tx.destroy(); rx.destroy() },
  }
}
const bulk = Buffer.alloc(32768)
for (let i = 0; i < bulk.length; i++) bulk[i] = (i * 31 + (i >>> 8)) % 251
const small = bulk.subarray(0, 200)
const inputs = { small: [small], bulk: [bulk], mixed: [bulk, bulk, bulk, small] }

async function run(variant, workload, n) {
  const codec = makeCodec(variant)
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false })
  await once(server, 'listening')
  const connect = async () => {
    const accepted = once(server, 'connection')
    const client = new WebSocket('ws://127.0.0.1:' + server.address().port, { perMessageDeflate: false })
    const [[peer]] = await Promise.all([accepted, once(client, 'open')])
    return [client, peer]
  }
  const [tx, left] = await connect(), [rx, right] = await connect()
  left.on('message', (data, binary) => right.send(data, { binary }))
  const input = inputs[workload], packets = workload === 'small' ? 4096 : 512
  const latencies = [], starts = new Float64Array(packets)
  let sent = 0, received = 0, wireBytes = 0, plainBytes = 0, timer
  const cpu = process.cpuUsage(), start = performance.now()
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('delivery timed out')), 30_000)
      const send = () => {
        const i = sent++, plain = input[i % input.length]
        starts[i] = performance.now()
        const packet = codec.encode(plain, i)
        wireBytes += Buffer.byteLength(packet)
        plainBytes += plain.length
        tx.send(packet)
      }
      rx.on('message', data => {
        const i = received++, expected = input[i % input.length]
        const decoded = codec.decode(data, i)
        assert.ok(expected.equals(decoded))
        if (expected === small) latencies.push(performance.now() - starts[i])
        if (sent < packets) send()
        if (received === packets) resolve()
      })
      for (let i = 0; i < 8; i++) send()
    })
    const ms = performance.now() - start, cost = process.cpuUsage(cpu)
    latencies.sort((a, b) => a - b)
    const smallP95 = latencies[Math.ceil(latencies.length * 0.95) - 1]
    return { variant, workload, n, received, plainBytes, wireBytes, ms, smallP95, cpuMs: (cost.user + cost.system) / 1000 }
  } finally {
    clearTimeout(timer)
    codec.destroy()
    for (const socket of [tx, rx, left, right]) socket.terminate()
    server.close()
  }
}

const variants = ['owndsh', 'remote']
for (let n = -1; n < 6; n++) {
  for (const workload of Object.keys(inputs)) {
    for (const variant of n % 2 ? variants.toReversed() : variants) {
      const result = await run(variant, workload, n)
      if (n >= 0) console.log(JSON.stringify(result))
    }
  }
}
