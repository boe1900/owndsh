import { createNodePeerFactory } from '../src/remote/transport-adapters.js'
import type { DirectPeerFactory, SecureLinkOptions } from '@owndsh/remote-core'
import { describe, it, expect, vi } from 'vitest'
import { encodeKey, generateNoiseKeyPair, deferred, NoiseSession, decodeCarrierFrame, encodeCarrierFrame, DSH_CARRIER_VERSION } from '@owndsh/remote-core'
import { remoteProtocolSha256, parseRemoteControlFrame, parseRemoteRelayFrame, type RemoteControlFrame } from '@owndsh/contracts'
import { SecureDshLink, remoteFrameId } from '../src/remote/secure-link.js'
import { RemoteServerConnection, type RemoteSocketLike } from '../src/remote/server-connection.js'
import type { DshCarrier } from '../src/remote/dsh-carrier.js'

class Socket implements RemoteSocketLike {
  readonly callbacks = new Map<string, (event: { data?: unknown; code?: number }) => void>()
  closed = false
  constructor(readonly sender: (text: string | Uint8Array) => void) {}
  send(text: string | Uint8Array): void { if (this.closed) throw new Error('closed'); this.sender(text) }
  close(): void { this.closed = true }
  addEventListener(type: string, listener: (event: { data?: unknown; code?: number }) => void): void { this.callbacks.set(type, listener) }
  message(value: unknown): void { this.callbacks.get('message')?.({ data: value instanceof Uint8Array ? value : JSON.stringify(value) }) }
}
const ack = () => ({ v: 1, type: 'hello.ack', id: remoteFrameId(), ts: Date.now(), payload: {
  peerRole: 'host', relayOnly: false, protocolSha256: remoteProtocolSha256, serverTime: Date.now(),
} })

async function linked(carrier: DshCarrier, ttl = 60_000, createPeer?: DirectPeerFactory, relayOnly = false, reconnectControl?: SecureLinkOptions['reconnectControl'], split: false | 'ok' | 'stall' | 'mismatch' = false) {
  const hostKey = generateNoiseKeyPair(), controllerKey = generateNoiseKeyPair()
  let hostLink: SecureDshLink, clientLink: SecureDshLink
  const ciphertexts: Uint8Array[] = []
  const hostConnection = new RemoteServerConnection({ onFrame: frame => hostLink?.control(frame), onRelay: frame => hostLink.relay(frame) })
  const controllerConnection = new RemoteServerConnection({ onFrame: frame => clientLink?.control(frame), onRelay: frame => clientLink.relay(frame) })
  const deliver = (socket: Socket, frame: unknown) => queueMicrotask(() => socket.message(frame))
  const hostSocket = new Socket(text => route(text, false))
  const controllerSocket = new Socket(text => route(text, true))
  const hostRelay = new Socket(data => relay(data, 'host'))
  const controllerRelay = new Socket(data => relay(data, 'controller'))
  const bindings = { host: crypto.randomUUID(), controller: crypto.randomUUID() }
  const leaseId = crypto.randomUUID()
  const attachments = new Map<string, string>()
  const dials: string[][] = []
  function factory(control: Socket, data: Socket) {
    let first = true
    return { open: async (url: string, token: string) => {
      dials.push([url, token])
      if (first) { first = false; return control }
      return data
    } }
  }
  function relay(data: string | Uint8Array, role: 'host' | 'controller') {
    if (typeof data === 'string') {
      const frame = parseRemoteControlFrame(JSON.parse(data))
      if (frame.type !== 'relay.attach' || frame.payload.deviceId !== '1' || frame.payload.role !== role ||
          frame.payload.protocolSha256 !== remoteProtocolSha256 || frame.payload.linkId !== identity.linkId) throw new Error('invalid attach')
      if (frame.payload.bindingId !== bindings[role]) throw new Error('wrong role binding')
      attachments.set(role, frame.payload.bindingId)
      if (attachments.size === 2 && split !== 'stall') {
        const ready = { v: 1, id: remoteFrameId(), ts: Date.now(), type: 'relay.ready',
          payload: { linkId: split === 'mismatch' ? remoteFrameId('rln') : identity.linkId, leaseId, expiresAt: Date.now() + ttl } }
        deliver(controllerRelay, ready)
        deliver(hostRelay, ready)
      }
    } else {
      const frame = parseRemoteRelayFrame(data)
      if (frame.kind !== 'data' || attachments.size !== 2) throw new Error('unexpected data')
      ciphertexts.push(frame.payload)
      deliver(role === 'controller' ? hostRelay : controllerRelay, data)
    }
  }
  function route(text: string | Uint8Array, controller: boolean) {
    const source = controller ? controllerSocket : hostSocket
    const target = controller ? hostSocket : controllerSocket
    const value = typeof text === 'string' ? JSON.parse(text) : text
    if (value instanceof Uint8Array || 'kind' in value) {
      const frame = parseRemoteRelayFrame(value)
      if (frame.kind === 'data' && split) throw new Error('binary on control')
      if (frame.kind === 'data') ciphertexts.push(frame.payload)
      deliver(target, value)
      return
    }
    const frame = parseRemoteControlFrame(value)
    if (frame.type === 'hello') { const hello = ack(); deliver(source, { ...hello, payload: { ...hello.payload, peerRole: frame.payload.role, relayOnly, ...(split && { splitRelay: true }) } }); return }
    if (split && (frame.type === 'connect.request' || frame.type === 'connect.accept')) {
      if (frame.type === 'connect.request' && !frame.payload.splitRelay) throw new Error('missing split request')
      deliver(target, { ...frame, payload: { ...frame.payload, bindingId: controller ? bindings.host : bindings.controller } })
      return
    }
    if (split && frame.type === 'connection.lease.acquire') throw new Error('unexpected separate lease')
    if (frame.type === 'connection.lease.acquire' || frame.type === 'connection.lease.renew') {
      const response = { ...frame, payload: { ...frame.payload, expiresAt: Date.now() + ttl } }
      deliver(hostSocket, response); deliver(controllerSocket, response); return
    }
    deliver(target, frame)
  }
  await Promise.all([
    hostConnection.connect('ws://test', 'host-token', factory(hostSocket, hostRelay), new AbortController().signal, { deviceId: '1', capabilities: [] }),
    controllerConnection.connect('ws://test', 'controller-token', factory(controllerSocket, controllerRelay), new AbortController().signal, { role: 'controller', deviceId: 'ctl_01ARZ3NDEKTSV4RRFFQ69G5FAV', capabilities: [] }),
  ])
  const identity = { ...(createPeer ? { createPeer } : {}), linkId: 'rln_01ARZ3NDEKTSV4RRFFQ69G5FAV', hostDeviceId: '1', controllerId: 'ctl_01ARZ3NDEKTSV4RRFFQ69G5FAV', hostPublicKey: encodeKey(hostKey.publicKey), controllerPublicKey: encodeKey(controllerKey.publicKey), serverNow: Date.now }
  hostLink = new SecureDshLink({ ...identity, role: 'host', localKey: hostKey, connection: hostConnection, openCarrier: async () => carrier, closed() {} })
  clientLink = new SecureDshLink({ ...identity, ...(reconnectControl && { reconnectControl }), role: 'controller', localKey: controllerKey, connection: controllerConnection, closed() {} })
  return { hostLink, clientLink, leaseId, hostConnection, controllerConnection, controllerRelay, hostRelay, attachments, dials, ciphertexts, accept: () => clientLink.start('synthetic-ticket'.repeat(2)), close: () => { clientLink.close(); hostLink.close(); hostConnection.close(); controllerConnection.close() } }
}

describe('secure DSH link', () => {
  it('rejects a Host with the same Harness version and no carrier revision before admitting business', async () => {
    const encrypt = NoiseSession.prototype.encrypt
    const oldHost = vi.spyOn(NoiseSession.prototype, 'encrypt').mockImplementation(function (this: NoiseSession, bytes) {
      if (decodeCarrierFrame(bytes).kind !== 'ready') return encrypt.call(this, bytes)
      const oldReady = new TextEncoder().encode(JSON.stringify({ kind: 'ready', version: DSH_CARRIER_VERSION }))
      return encrypt.call(this, oldReady)
    })
    let calls = 0
    const fixture = await linked({ async fetch() { calls++; return new Response('remote') }, async openMux() { throw new Error('unused') }, close() {} })
    try {
      fixture.accept()
      await expect(fixture.clientLink.ready.promise).rejects.toThrow()
      expect(fixture.clientLink.signal.aborted).toBe(true)
      expect(() => fixture.clientLink.fetch('/api/session/list', { method: 'POST', headers: {} })).toThrow()
      expect(calls).toBe(0)
    } finally { fixture.close(); oldHost.mockRestore() }
  })
  it('rejects an authenticated old Host ready before admitting any business request', async () => {
    const encrypt = NoiseSession.prototype.encrypt
    const oldHost = vi.spyOn(NoiseSession.prototype, 'encrypt').mockImplementation(function (this: NoiseSession, bytes) {
      const frame = decodeCarrierFrame(bytes)
      return encrypt.call(this, encodeCarrierFrame(frame.kind === 'ready' ? { ...frame, version: '0.2.1-rc.5' } : frame))
    })
    let calls = 0
    const fixture = await linked({ async fetch() { calls++; return new Response('remote') }, async openMux() { throw new Error('unused') }, close() {} })
    try {
      fixture.accept()
      await expect(fixture.clientLink.ready.promise).rejects.toThrow('ENT_REMOTE_DSH_VERSION')
      expect(fixture.clientLink.signal.aborted).toBe(true)
      expect(() => fixture.clientLink.fetch('/api/session/list', { method: 'POST', headers: {} })).toThrow()
      expect(calls).toBe(0)
    } finally { fixture.close(); oldHost.mockRestore() }
  })
  it('requires two Noise messages plus lease, encrypts carrier paths and closes on revoke', async () => {
    let calls = 0
    let closed = false
    const fixture = await linked({
      async fetch(_path, init) { calls++; return new Response(init.body, { status: 200, headers: { 'content-type': 'application/octet-stream' } }) },
      async openMux() { throw new Error('unused') }, close() { closed = true },
    })
    try {
      expect(() => fixture.clientLink.fetch('/api/session/prompt', { method: 'POST', headers: {} })).toThrow('LEASE')
      fixture.accept()
      const link = await fixture.clientLink.ready.promise
      const payload = new Uint8Array(250_000).fill(91)
      const response = await link.fetch('/api/session/prompt', { method: 'POST', headers: {}, body: new ReadableStream({ start(c) { c.enqueue(payload); c.close() } }) })
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(payload)
      expect(calls).toBe(1)
      expect(fixture.ciphertexts.length).toBeGreaterThan(0)
      expect(fixture.ciphertexts.every(value => value.byteLength <= 65_536 && !Buffer.from(value).includes(Buffer.from('/api/session/prompt')))).toBe(true)
      fixture.hostLink.control({ v: 1, type: 'connection.lease.release', id: remoteFrameId(), ts: Date.now(), payload: { linkId: link.linkId, leaseId: '00000000-0000-0000-0000-000000000000' } })
      expect(fixture.hostLink.signal.aborted).toBe(true)
      expect(closed).toBe(true)
      await vi.waitFor(() => expect(link.signal.aborted).toBe(true))
      expect(() => link.fetch('/api/session/prompt', { method: 'POST', headers: {} })).toThrow()
      expect(calls).toBe(1)
    } finally { fixture.close() }
  })
  it('expires locally without waiting for another Server frame', async () => {
    const fixture = await linked({ async fetch() { return new Response('remote') }, async openMux() { throw new Error('unused') }, close() {} }, 50)
    try { fixture.accept(); const link = await fixture.clientLink.ready.promise; await vi.waitFor(() => expect(link.signal.aborted).toBe(true)) }
    finally { fixture.close() }
  })
  it('awaits asynchronous hello.ack and fences old socket callbacks after reconnect', async () => {
    const sockets: Socket[] = []
    const connection = new RemoteServerConnection()
    const factory = { open: async () => { const socket = new Socket(() => {}); sockets.push(socket); return socket } }
    let ready = false
    const first = connection.connect('ws://test', 'token', factory, new AbortController().signal, { deviceId: '1', capabilities: [] }).then(() => { ready = true })
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    expect(ready).toBe(false)
    sockets[0]!.message(ack()); await first; expect(connection.currentState()).toBe('READY')
    connection.close()
    const second = connection.connect('ws://test', 'token', factory, new AbortController().signal, { deviceId: '1', capabilities: [] })
    await vi.waitFor(() => expect(sockets).toHaveLength(2))
    sockets[1]!.message(ack()); await second
    sockets[0]!.callbacks.get('close')?.({})
    sockets[0]!.message({ invalid: true })
    expect(connection.currentState()).toBe('READY')
    connection.close()
  })
})

it('upgrades an in-use encrypted link to real loopback RTC and retires it on route loss', async () => {
  const factory = createNodePeerFactory([], '127.0.0.1')
  const drops: Array<() => void> = []
  let fetched = 0
  const data = Uint8Array.from({ length: 370_001 }, (_, i) => i % 251)
  const f = await linked({
    async fetch() { fetched++; return new Response(data) },
    async openMux() { throw new Error('unused') }, close() {},
  }, 60_000, async events => {
    drops.push(() => events.close())
    return factory(events)
  })
  try {
    f.accept()
    await f.clientLink.ready.promise
    expect(f.clientLink.transport).toBe('relay')
    const read = async () => {
      const result = await f.clientLink.fetch('/api/test', { method: 'GET', headers: {} })
      expect(Buffer.from(await result.arrayBuffer()).equals(data)).toBe(true)
    }
    await read()
    await vi.waitFor(() => {
      expect(f.hostLink.transport).toBe('p2p')
      expect(f.clientLink.transport).toBe('p2p')
    }, { timeout: 13_000 })
    const before = f.ciphertexts.length
    await read()
    expect(f.ciphertexts.length).toBe(before)
    drops[0]!()
    expect(f.clientLink.signal.reason.message).toBe('ENT_REMOTE_DIRECT_LOST')
    expect(fetched).toBe(2)
  } finally { f.close() }
}, 20_000)

it('serves requests immediately on relay even if the direct runtime cannot load', async () => {
  const f = await linked({
    async fetch() { return new Response('relay') },
    async openMux() { throw new Error('unused') }, close() {},
  }, 60_000, async () => { throw new Error('unsupported') })
  try {
    f.accept()
    await f.clientLink.ready.promise
    expect(await (await f.clientLink.fetch('/api/test', { method: 'GET', headers: {} })).text()).toBe('relay')
    expect(f.clientLink.transport).toBe('relay')
  } finally { f.close() }
})

it('enforces relay-only on both peers including wake, retry and fresh leases', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  const factory = vi.fn(async () => { throw new Error('RTC must not start') })
  const f = await linked({
    async fetch() { return new Response('ok') },
    async openMux() { throw new Error('unused') }, close() {},
  }, 60_000, factory, true)
  try {
    f.accept()
    await f.clientLink.ready.promise
    for (let i = 0; i < 100; i++) {
      f.clientLink.resume(true)
      await vi.advanceTimersByTimeAsync(2_000)
    }
    const response = await f.clientLink.fetch('/api/session/list', { method: 'GET', headers: {} })
    expect(await response.text()).toBe('ok')
    expect(factory).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0) // Flush the channel release sent after the final read.
    expect(f.clientLink.stats()).toMatchObject({ route: 'relay', direct: 'policy', rttMs: 0, queueDepth: 0 })
    expect(f.hostLink.stats().direct).toBe('policy')
    expect(f.clientLink.stats().sentBytes).toBeGreaterThan(0)
  } finally { f.close(); vi.useRealTimers() }
})

it('never serves a stale lease after a long sleep even when monotonic time was paused', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const fetch = vi.fn(async () => new Response('unexpected'))
  const f = await linked({ fetch, async openMux() { throw new Error('unused') }, close() {} })
  try {
    f.accept()
    await f.clientLink.ready.promise
    vi.setSystemTime(Date.now() + 120_000)
    expect(() => f.clientLink.fetch('/api/session/prompt', { method: 'POST', headers: {} })).toThrow('LEASE')
    expect(f.clientLink.signal.reason.message).toBe('ENT_REMOTE_NETWORK')
    expect(fetch).not.toHaveBeenCalled()
  } finally { f.close(); vi.useRealTimers() }
})

it('keeps an in-flight POST and its response on the same real RTC connection across gateway replacement', async () => {
  const requested = deferred<void>()
  const respond = deferred<void>()
  const fetch = vi.fn(async () => { requested.resolve(); await respond.promise; return new Response('one response') })
  const sendHost = vi.fn<(frame: RemoteControlFrame) => void>()
  const newHost = { currentState: () => 'READY', send: sendHost, sendRelay: vi.fn() }
  const sendController = vi.fn<(frame: RemoteControlFrame) => void>()
  const newController = { currentState: () => 'READY', send: sendController, sendRelay: vi.fn() }
  const close = vi.fn()
  const dial = vi.fn(async () => ({ connection: newController, serverNow: Date.now, close }))
  dial.mockRejectedValueOnce(new Error('ENT_REMOTE_UNAVAILABLE'))
  const factory = vi.fn(createNodePeerFactory([], '127.0.0.1'))
  const f = await linked({ fetch, async openMux() { throw new Error('unused') }, close() {} }, 60_000, factory, false, dial)
  const { clientLink, hostLink } = f
  try {
    f.accept()
    await clientLink.ready.promise
    await vi.waitFor(() => expect([clientLink.transport, hostLink.transport]).toEqual(['p2p', 'p2p']), { timeout: 13_000 })
    const before = f.ciphertexts.length
    const pending = clientLink.fetch('/api/session/prompt', { method: 'POST', headers: {} })
    await requested.promise
    hostLink.socketClosed(f.hostConnection, 'ENT_REMOTE_NETWORK')
    clientLink.socketClosed(f.controllerConnection, 'ENT_REMOTE_NETWORK')
    respond.resolve()
    expect(await (await pending).text()).toBe('one response')
    expect(fetch).toHaveBeenCalledOnce()
    hostLink.hostReconnected(newHost, Date.now)
    await vi.waitFor(() => expect(sendController).toHaveBeenCalledOnce(), { timeout: 3000 })
    const request = parseRemoteControlFrame(sendController.mock.calls[0]![0])
    expect(request.type).toBe('connection.resume')
    hostLink.control(request, newHost)
    const accepted = parseRemoteControlFrame(sendHost.mock.calls[0]![0])
    if (accepted.type !== 'connection.resume.accept') throw new Error('resume not accepted')
    const ack = parseRemoteControlFrame({ ...accepted, type: 'connection.resumed', payload: {
      ...accepted.payload, nextLeaseId: crypto.randomUUID(), expiresAt: Date.now() + 60_000,
    } })
    hostLink.control(ack, newHost)
    clientLink.control(ack, newController)
    clientLink.socketClosed(f.controllerConnection)
    hostLink.socketClosed(f.hostConnection)
    expect(await (await clientLink.fetch('/api/session/list', { method: 'GET', headers: {} })).text()).toBe('one response')
    expect(dial).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(factory).toHaveBeenCalledTimes(2)
    expect(f.ciphertexts).toHaveLength(before)
    expect(newHost.sendRelay).not.toHaveBeenCalled()
    expect(newController.sendRelay).not.toHaveBeenCalled()
    clientLink.relay({ v: 1, kind: 'close', linkId: clientLink.linkId, code: 'ENT_REMOTE_TAKEN_OVER', seq: 0 }, newController)
    expect(clientLink.signal.reason.message).toBe('ENT_REMOTE_TAKEN_OVER')
    expect(close).toHaveBeenCalledOnce()
  } finally { respond.resolve(); f.close() }
}, 20_000)

it.each([1200, 60_000])('never extends a detached link past its original lease or the ten second limit (ttl=%i)', async ttl => {
  vi.useFakeTimers()
  const late = deferred<{ connection: RemoteServerConnection; serverNow: () => number; close: () => void }>()
  const reconnect = vi.fn((_signal: AbortSignal) => late.promise)
  const close = vi.fn()
  const f = await linked({ async fetch() { throw new Error('unexpected request') }, async openMux() { throw new Error() }, close() {} },
    ttl, undefined, false, reconnect)
  try {
    f.accept()
    await f.clientLink.ready.promise
    const route = vi.spyOn(f.clientLink, 'transport', 'get').mockReturnValue('p2p')
    f.clientLink.socketClosed(f.controllerConnection, 'ENT_REMOTE_NETWORK')
    await vi.advanceTimersByTimeAsync(Math.min(ttl, 10_000) - 1)
    expect(f.clientLink.signal.aborted).toBe(false)
    expect(reconnect).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(f.clientLink.signal.reason.message).toBe('ENT_REMOTE_NETWORK')
    expect(reconnect.mock.calls[0]![0].aborted).toBe(true)
    late.resolve({ connection: f.controllerConnection, serverNow: Date.now, close })
    await vi.advanceTimersByTimeAsync(0)
    expect(close).toHaveBeenCalledOnce()
    route.mockRestore()
  } finally { f.close(); vi.useRealTimers() }
})

describe('dedicated binary relay', () => {
  const carrier = { async fetch() { return new Response('result') }, async openMux() { throw new Error('unused') }, close() {} }

  it('keeps the same encrypted stream during control recovery under a relay-only policy', async () => {
    vi.useFakeTimers()
    const requested = deferred<void>()
    const respond = deferred<void>()
    const fetch = vi.fn(async () => { requested.resolve(); await respond.promise; return new Response('ok') })
    const replacement = () => ({ relayOnly: true, splitRelay: true, currentState: () => 'READY', send: vi.fn<(frame: RemoteControlFrame) => void>(), sendRelay: vi.fn() })
    const next = replacement(), nextHost = replacement()
    const dial = vi.fn(async () => ({ connection: next, serverNow: Date.now, close: vi.fn() }))
    const f = await linked({ ...carrier, fetch }, 60_000, undefined, true, dial, 'ok')
    try {
      f.accept()
      await f.clientLink.ready.promise
      expect(f.dials).toEqual([['ws://test', 'host-token'], ['ws://test', 'controller-token'], ['ws://test', 'controller-token'], ['ws://test', 'host-token']])
      expect(f.attachments.size).toBe(2)
      expect(f.attachments.get('host')).not.toEqual(f.attachments.get('controller'))
      const pending = f.clientLink.fetch('/api/session/prompt', { method: 'POST', headers: {} })
      await requested.promise
      f.hostLink.socketClosed(f.hostConnection, 'ENT_REMOTE_NETWORK')
      f.clientLink.socketClosed(f.controllerConnection, 'ENT_REMOTE_NETWORK')
      respond.resolve()
      expect(await (await pending).text()).toBe('ok')
      expect(fetch).toHaveBeenCalledOnce()
      f.hostLink.hostReconnected(nextHost, Date.now)
      await vi.advanceTimersByTimeAsync(500)
      expect(dial).toHaveBeenCalledOnce()
      const request = parseRemoteControlFrame(next.send.mock.calls[0]![0])
      expect(request.payload).toMatchObject({ leaseId: f.leaseId })
      f.hostLink.control(request, nextHost)
      const accepted = parseRemoteControlFrame(nextHost.send.mock.calls[0]![0])
      if (accepted.type !== 'connection.resume.accept') throw new Error('not accepted')
      const ack = parseRemoteControlFrame({ ...accepted, type: 'connection.resumed', payload: {
        ...accepted.payload, nextLeaseId: crypto.randomUUID(), expiresAt: Date.now() + 60_000,
      } })
      f.hostLink.control(ack, nextHost)
      f.clientLink.control(ack, next)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(next.send.mock.calls.at(-1)?.[0].type).toBe('connection.lease.renew')
      expect(await (await f.clientLink.fetch('/api/session/list', { method: 'GET', headers: {} })).text()).toBe('ok')
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(next.sendRelay).not.toHaveBeenCalled()
      expect(f.dials).toHaveLength(4)
    } finally { respond.resolve(); f.close(); vi.useRealTimers() }
    expect(f.hostRelay.closed && f.controllerRelay.closed).toBe(true)
  })

  it.each(['stall', 'mismatch'] as const)('aborts both pending sockets on relay pairing failure (%s)', async fault => {
    vi.useFakeTimers()
    const f = await linked(carrier, 60_000, undefined, false, undefined, fault)
    try {
      f.accept()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(f.attachments.size).toBe(2)
      expect(f.ciphertexts).toHaveLength(0)
      expect(f.hostRelay.closed && f.controllerRelay.closed).toBe(true)
      expect(f.clientLink.signal.reason.message).toBe(fault === 'stall' ? 'ENT_REMOTE_NETWORK' : 'ENT_REMOTE_PROTOCOL')
    } finally { f.close(); vi.useRealTimers() }
  })

  it.each([[1006, 'ENT_REMOTE_NETWORK'], [4503, 'ENT_REMOTE_NETWORK'], [4510, 'ENT_REMOTE_AUTH_UNAVAILABLE'], [4003, 'ENT_AUTH_REQUIRED']] as const)(
    'retires an active relay with close code %i without attempting control recovery', async (code, reason) => {
      const dial = vi.fn()
      const f = await linked(carrier, 60_000, undefined, true, dial, 'ok')
      try {
        f.accept()
        await f.clientLink.ready.promise
        f.controllerRelay.callbacks.get('close')?.({ code })
        expect(f.clientLink.signal.reason.message).toBe(reason)
        expect(dial).not.toHaveBeenCalled()
      } finally { f.close() }
    })

  it('preserves a healthy RTC route after relay network failure but closes it on authorization loss', async () => {
    const f = await linked(carrier, 60_000, createNodePeerFactory([], '127.0.0.1'), false, undefined, 'ok')
    try {
      f.accept()
      await f.clientLink.ready.promise
      await vi.waitFor(() => expect([f.clientLink.transport, f.hostLink.transport]).toEqual(['p2p', 'p2p']), { timeout: 13_000 })
      f.controllerRelay.callbacks.get('close')?.({ code: 1006 })
      expect(await (await f.clientLink.fetch('/api/session/list', { method: 'GET', headers: {} })).text()).toBe('result')
      f.hostRelay.message({ v: 1, kind: 'close', linkId: f.hostLink.linkId, seq: 0, code: 'ENT_REMOTE_TAKEN_OVER' })
      expect(f.hostLink.signal.reason.message).toBe('ENT_REMOTE_TAKEN_OVER')
    } finally { f.close() }
  }, 20_000)
})
