import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from './link.mjs'

// First four bytes identify the request, byte 4 selects a 200 B echo or
// 32 KiB response. Each verified reply admits exactly one more file request.
const packet = Buffer.alloc(32768)
for (let i = 0; i < packet.length; i++) packet[i] = (i * 31 + (i >>> 7)) % 251

export async function session(server, variant) {
  const pair = await open(server, variant)
  const { host, client } = pair
  const waiting = new Map()
  let serial = 0, fault
  function fail(err) {
    fault ??= err
    for (const { reject } of waiting.values()) reject(err)
    waiting.clear()
  }
  for (const end of [client, host]) {
    end.socket.on('error', fail)
    end.socket.on('close', () => fail(new Error('closed')))
  }
  host.socket.on('message', (data, binary) => {
    try {
      const request = Buffer.from(host.decode(data, binary))
      assert.equal(request.length, 200)
      assert.ok(request.subarray(5).equals(packet.subarray(5, 200)))
      const response = request[4] ? Buffer.from(packet) : request
      if (request[4]) request.copy(response, 0, 0, 5)
      host.send(response).catch(fail)
    } catch (err) { fail(err) }
  })
  client.socket.on('message', (data, binary) => {
    try {
      const plain = client.decode(data, binary)
      const response = Buffer.from(plain.buffer, plain.byteOffset, plain.byteLength)
      const id = response.readUInt32BE()
      const entry = waiting.get(id)
      assert.ok(entry, 'unexpected response')
      assert.equal(response.length, entry.bulk ? 32768 : 200)
      assert.equal(response[4], Number(entry.bulk))
      assert.ok(response.subarray(5).equals(packet.subarray(5, response.length)))
      waiting.delete(id)
      entry.resolve(performance.now() - entry.start)
    } catch (err) { fail(err) }
  })
  function request(bulk = false) {
    if (fault) return Promise.reject(fault)
    const id = ++serial
    const data = Buffer.from(packet.subarray(0, 200))
    data.writeUInt32BE(id)
    data[4] = Number(bulk)
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject, bulk, start: performance.now() })
      client.send(data).catch(fail)
    })
  }
  function snapshot() {
    const tx = host.stats(), rx = client.stats()
    assert.equal(waiting.size, 0)
    assert.equal(tx.sent, rx.received)
    assert.equal(rx.sent, tx.received)
    assert.equal(tx.received, tx.sent)
    return { replies: tx.sent, bytes: tx.bytes + rx.bytes }
  }
  return { ...pair, request, snapshot }
}

export async function soak(server, variant, seconds, report) {
  const s = await session(server, variant)
  const start = performance.now()
  let maxMs = 0, tick = 0
  try {
    while (performance.now() - start < seconds * 1000) {
      maxMs = Math.max(maxMs, await s.request(++tick % 10 === 0))
      if (tick % 60 === 0) report({ tick, ...s.snapshot(), maxMs, rss: process.memoryUsage.rss() })
      await delay(Math.max(0, start + tick * 1000 - performance.now()))
    }
    return { ...s.snapshot(), maxMs, elapsedMs: performance.now() - start }
  } finally { s.close() }
}
