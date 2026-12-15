// Real Noise IK and both dedicated relay formats. A single TCP leg lets netem
// apply the requested end-to-end RTT exactly once. No gateway or user account.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import * as remote from 'bench-crypto'
import * as protocol from 'bench-protocol'
import { RelaySendPacer, waitForRelayCapacity } from 'bench-pacing'
import { nodeNoise } from '../../packages/bundle/src/remote/node-noise.ts'
import * as core from '../../packages/remote-core/lib/noise.js'
import * as wire from '../../packages/contracts/lib/remote.js'

const connectionId = '0198abc8-1001-7abc-8123-123456789abc'
const hostId = '0198abc8-2001-7abc-8123-123456789abc'
const clientId = '0198abc8-3001-7abc-8123-123456789abc'
const linkId = 'rln_01ARZ3NDEKTSV4RRFFQ69G5FAV'

function endpoint(own, local, peer, initiator, prologue, socket, pacer) {
  const noise = own
    ? new core.NoiseSession({ acceleration: nodeNoise, local, remote: peer.publicKey, initiator, prologue })
    : new remote.NoiseIkSession({
      role: initiator ? 'initiator' : 'responder', localPrivateKey: core.encodeKey(local.secretKey),
      localPublicKey: core.encodeKey(local.publicKey), remotePublicKey: core.encodeKey(peer.publicKey), prologue,
    })
  let sent = 0, received = 0, bytes = 0, tail = Promise.resolve()
  async function transmit(plain) {
    const payload = noise.encrypt(plain)
    const seq = sent++
    const packet = own ? wire.encodeRemoteRelayFrame({ v: 1, kind: 'data', linkId, seq, payload })
      : protocol.encodeRelayDataFrame(protocol.createRelayDataFrame('relay', {
        connectionId, targetDeviceId: initiator ? hostId : clientId, counter: seq,
        ciphertext: protocol.toBase64Url(payload),
      }))
    bytes += Buffer.byteLength(packet)
    if (own) {
      await new Promise((resolve, reject) => socket.send(packet, err => err ? reject(err) : resolve()))
    } else {
      if (pacer) await pacer.consume(Buffer.byteLength(packet))
      await waitForRelayCapacity(socket)
      socket.send(packet)
    }
  }
  return {
    noise, socket,
    stats: () => ({ sent, received, bytes }),
    send(plain) { return tail = tail.then(() => transmit(plain)) },
    decode(data, binary) {
      assert.equal(binary, own)
      const seq = received++
      if (own) {
        const frame = wire.parseRemoteRelayFrame(data)
        assert.equal(frame.linkId, linkId)
        assert.equal(frame.seq, seq)
        return noise.decrypt(seq, frame.payload)
      }
      const frame = protocol.decodeRelayDataFrame(data.toString('utf8')).payload
      assert.equal(frame.connectionId, connectionId)
      assert.equal(frame.targetDeviceId, initiator ? clientId : hostId)
      assert.equal(frame.counter, seq)
      return noise.decrypt(protocol.fromBase64Url(frame.ciphertext))
    },
    close() { pacer?.close(); socket.terminate(); noise.destroy() },
  }
}

export async function listen() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false })
  await once(server, 'listening')
  return server
}

export async function open(server, variant) {
  const own = variant === 'own'
  const a = core.generateNoiseKeyPair(), b = core.generateNoiseKeyPair()
  const prologue = own ? core.createNoisePrologue({
    linkId, hostDeviceId: hostId, controllerId: clientId,
    controllerPublicKey: core.encodeKey(a.publicKey), hostPublicKey: core.encodeKey(b.publicKey),
  }) : remote.createNoisePrologue(connectionId, hostId, clientId)
  const accepted = once(server, 'connection')
  const start = performance.now()
  const ws = new WebSocket('ws://127.0.0.1:' + server.address().port, { perMessageDeflate: false })
  const [[peer]] = await Promise.all([accepted, once(ws, 'open')])
  const client = endpoint(own, a, b, true, prologue, ws)
  const host = endpoint(own, b, a, false, prologue, peer, variant === 'remote' ? new RelaySendPacer() : null)
  const socketMs = performance.now() - start
  const request = once(peer, 'message'), response = once(ws, 'message')
  ws.send(client.noise.writeHandshake())
  host.noise.readHandshake((await request)[0])
  peer.send(host.noise.writeHandshake())
  client.noise.readHandshake((await response)[0])
  assert.ok(host.noise.complete && client.noise.complete)
  const openMs = performance.now() - start
  return { host, client, openMs, socketMs, close() { client.close(); host.close() } }
}
