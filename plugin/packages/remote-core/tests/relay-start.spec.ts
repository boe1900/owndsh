import { remoteProtocolSha256 } from '@owndsh/contracts'
import { expect, it, vi } from 'vitest'
import { RelayChannel, type RelaySocket } from '../src/relay-channel.js'
import { deferred, encodeKey, generateNoiseKeyPair, SecureDshLink, type SecureLinkOptions } from '../src/index.js'

function fixture() {
  const localKey = generateNoiseKeyPair()
  const socket = { addEventListener: vi.fn(), send: vi.fn(), close: vi.fn() }
  const pending = deferred<RelaySocket>()
  const options = {
    role: 'controller', linkId: 'rln_01ARZ3NDEKTSV4RRFFQ69G5FAV', hostDeviceId: '1',
    controllerId: 'ctl_01ARZ3NDEKTSV4RRFFQ69G5FAV', localKey, controllerPublicKey: encodeKey(localKey.publicKey),
    hostPublicKey: encodeKey(generateNoiseKeyPair().publicKey), serverNow: Date.now, closed: vi.fn(),
    connection: { currentState: () => 'READY', splitRelay: true, send: vi.fn(), sendRelay: vi.fn(),
      openRelay: vi.fn(() => pending.promise) },
  } satisfies SecureLinkOptions
  return { options, pending, socket }
}

it.each(['socket', 'binding'])('requires both prerequisites when the %s arrives first', async first => {
  const { options, pending, socket } = fixture()
  const check = vi.fn()
  const channel = new RelayChannel(options.linkId, check, vi.fn(), vi.fn(), vi.fn())
  try {
    const prepare = channel.prepare(options)
    const binding = crypto.randomUUID()
    if (first === 'binding') channel.attach(binding)
    else { pending.resolve(socket); await prepare }
    expect(socket.send).not.toHaveBeenCalled()
    expect(check).not.toHaveBeenCalled()
    if (first === 'binding') { pending.resolve(socket); await prepare }
    else channel.attach(binding)
    expect(check).not.toHaveBeenCalled()
    expect(socket.send).toHaveBeenCalledOnce()
    expect(JSON.parse(socket.send.mock.calls[0]![0]).payload.bindingId).toBe(binding)
    expect(channel.ready).toBe(false)
  } finally { channel.close() }
})

it('pipelines only the request, then waits for a verified hello before dialing data', async () => {
  const { options, pending, socket } = fixture()
  let state = 'CONNECTING'
  options.connection.currentState = () => state
  const link = new SecureDshLink(options)
  const request = link.request('synthetic-ticket'.repeat(2))
  expect(request.payload.splitRelay).toBe(true)
  expect(options.connection.openRelay).not.toHaveBeenCalled()
  state = 'READY'
  link.control({ v: 1, id: request.id, type: 'hello.ack', ts: 0,
    payload: { peerRole: 'controller', splitRelay: true, relayOnly: true, protocolSha256: remoteProtocolSha256 } })
  expect(options.connection.openRelay).toHaveBeenCalledOnce()
  link.control({ v: 1, id: request.id, type: 'connection.lease.renew', ts: 0,
    payload: { linkId: options.linkId, leaseId: crypto.randomUUID(), expiresAt: Date.now() + 60_000 } })
  pending.resolve(socket)
  await expect(link.ready.promise).rejects.toThrow()
  expect(socket.send).not.toHaveBeenCalled()
})

it('never requests a lease or attaches a late socket after an invalid Noise response', async () => {
  const { options, pending, socket } = fixture()
  const link = new SecureDshLink(options)
  link.start('synthetic-ticket'.repeat(2))
  expect(options.connection.openRelay).toHaveBeenCalledOnce()
  link.control({ v: 1, id: 'rf_01ARZ3NDEKTSV4RRFFQ69G5FAV', type: 'connect.accept', ts: Date.now(),
    payload: { linkId: options.linkId, expiresAt: Date.now() + 1000, bindingId: crypto.randomUUID(), handshake: 'A'.repeat(64) } })
  pending.resolve(socket)
  await expect(link.ready.promise).rejects.toThrow()
  expect(options.connection.send.mock.calls.map(([frame]) => frame.type)).toEqual(['connect.request'])
  expect(socket.send).not.toHaveBeenCalled()
  expect(socket.close).toHaveBeenCalledOnce()
})
