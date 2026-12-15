import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { deferred } from '@owndsh/remote-core'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { afterEach, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { createNodeRemoteSocketFactory } from '../src/remote/node-socket-factory.js'
import { RemoteServerConnection, type RemoteSocketLike } from '../src/remote/server-connection.js'

const identity = { deviceId: '2', capabilities: ['remote.connect'] } as const
afterEach(() => vi.useRealTimers())

it.each(['timeout', 'abort'])('closes a late socket after %s even if the factory ignores abort', async trigger => {
  vi.useFakeTimers()
  const dial = deferred<RemoteSocketLike>()
  const connection = new RemoteServerConnection()
  const controller = new AbortController()
  const end = connection.connect('ws://example.invalid', 'test', { open: () => dial.promise }, controller.signal, identity).catch(String)
  if (trigger === 'timeout') await vi.advanceTimersByTimeAsync(10_000)
  else controller.abort()
  expect(connection.currentState()).toBe('CLOSED')
  await expect(end).resolves.toContain(trigger === 'timeout' ? 'ENT_REMOTE_TIMEOUT' : 'ENT_REMOTE_CLOSED')
  const close = vi.fn()
  dial.resolve({ send: vi.fn(), addEventListener: vi.fn(), close })
  await vi.advanceTimersByTimeAsync(0)
  expect(close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('shares one deadline between a slow upgrade and a stalled hello', async () => {
  vi.useFakeTimers()
  const dial = deferred<RemoteSocketLike>()
  const connection = new RemoteServerConnection()
  const end = connection.connect('ws://example.invalid', 'test', { open: () => dial.promise }, new AbortController().signal, identity).catch(String)
  await vi.advanceTimersByTimeAsync(9000)
  const close = vi.fn()
  dial.resolve({ send: vi.fn(), addEventListener: vi.fn(), close })
  await vi.advanceTimersByTimeAsync(999)
  expect(connection.currentState()).toBe('AUTHENTICATED')
  await vi.advanceTimersByTimeAsync(1)
  await expect(end).resolves.toContain('ENT_REMOTE_TIMEOUT')
  expect(close).toHaveBeenCalledWith(4408, 'handshake timeout')
  expect(vi.getTimerCount()).toBe(0)
})

it('aborts an actual HTTP upgrade that never answers', async () => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('listener unavailable')
  const controller = new AbortController()
  const upgrade = once(server, 'upgrade')
  const connection = new RemoteServerConnection()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const dial = connection.connect(`ws://127.0.0.1:${address.port}`, 'test', createNodeRemoteSocketFactory(), controller.signal, identity).catch(String)
  const [, socket] = await upgrade
  try {
    await vi.advanceTimersByTimeAsync(10_000)
    expect(connection.currentState()).toBe('CLOSED')
    await expect(dial).resolves.toContain('ENT_REMOTE_TIMEOUT')
  } finally {
    controller.abort()
    socket.destroy()
    server.close()
  }
})

it('probes a real socket and terminates a half-open link after two missed pongs, allowing a fresh probe after wake', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong: false })
  await once(server, 'listening')
  const address = server.address()
  if (typeof address === 'string' || !address) throw new Error('listener unavailable')
  const connected = once(server, 'connection')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  const socket = await createNodeRemoteSocketFactory().open(`ws://127.0.0.1:${address.port}`, 'test', new AbortController().signal)
  const peer: WebSocket = (await connected)[0]
  const closed = deferred<void>()
  const onClose = vi.fn(() => closed.resolve())
  socket.addEventListener('close', onClose)
  try {
    const ping = once(peer, 'ping', { signal: AbortSignal.timeout(1000) })
    await vi.advanceTimersByTimeAsync(15_000)
    const [data] = await ping
    peer.pong(data)
    const delivered = deferred<void>()
    socket.addEventListener('message', () => delivered.resolve())
    peer.send('delivered')
    await delivered.promise
    const second = once(peer, 'ping')
    await vi.advanceTimersByTimeAsync(15_000)
    await second
    const confirm = once(peer, 'ping', { signal: AbortSignal.timeout(1000) })
    await vi.advanceTimersByTimeAsync(10_000)
    await confirm
    const afterWake = once(peer, 'ping', { signal: AbortSignal.timeout(1000) })
    vi.setSystemTime(Date.now() + 60_000)
    await vi.advanceTimersByTimeAsync(10_000)
    peer.pong((await afterWake)[0])
    expect(server.clients.size).toBe(1)
    const resumed = deferred<void>()
    socket.addEventListener('message', () => resumed.resolve())
    peer.send('awake')
    await resumed.promise
    await vi.advanceTimersByTimeAsync(34_999)
    expect(onClose).not.toHaveBeenCalled()
    const ended = once(peer, 'close', { signal: AbortSignal.timeout(1000) })
    await vi.advanceTimersByTimeAsync(1)
    await Promise.all([ended, closed.promise])
    expect(onClose).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    peer.terminate()
    socket.close()
    server.close()
  }
})

it('uses binary WebSocket messages for data, keeps relay close textual and rejects legacy JSON data', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (typeof address === 'string' || !address) throw new Error('listener unavailable')
  const connected = once(server, 'connection')
  const onRelay = vi.fn()
  const connection = new RemoteServerConnection({ onRelay })
  try {
    await connection.connect(`ws://127.0.0.1:${address.port}`, 'test', createNodeRemoteSocketFactory(), new AbortController().signal)
    const peer: WebSocket = (await connected)[0]
    const linkId = 'rln_01ARZ3NDEKTSV4RRFFQ69G5FAV'
    const frame = { v: 1, kind: 'data', linkId, seq: 1, payload: Uint8Array.from({ length: 256 }, (_, i) => i) } as const
    const packet = once(peer, 'message')
    await connection.sendRelay(frame)
    const [bytes, isBinary] = await packet
    expect(isBinary).toBe(true)
    peer.send(bytes)
    await vi.waitFor(() => expect(onRelay).toHaveBeenCalledTimes(1))
    const received = onRelay.mock.calls[0]![0]
    expect(received.payload).toBeInstanceOf(Uint8Array)
    expect({ ...received, payload: Uint8Array.from(received.payload) }).toEqual(frame)
    const close = { v: 1, kind: 'close', linkId, seq: 0, code: 'CLIENT_CLOSED' } as const
    const closing = once(peer, 'message')
    await connection.sendRelay(close)
    const [text, binary] = await closing
    expect(binary).toBe(false)
    expect(JSON.parse(text.toString())).toEqual(close)
    peer.send(text, { binary: false })
    await vi.waitFor(() => expect(onRelay).toHaveBeenLastCalledWith(close))
    const invalid = once(peer, 'close')
    peer.send(JSON.stringify({ ...frame, payload: Buffer.from(frame.payload).toString('base64') }))
    expect((await invalid)[0]).toBe(4400)
    expect(onRelay).toHaveBeenCalledTimes(2)
  } finally {
    connection.close()
    for (const peer of server.clients) peer.terminate()
    server.close()
  }
})

it.each([
  [1006, 'ENT_REMOTE_NETWORK'], [4503, 'ENT_REMOTE_NETWORK'],
  [1000, undefined], [4003, undefined], [4400, undefined], [4510, undefined],
] as const)('classifies carrier close %s for link recovery', async (code, cause) => {
  const onState = vi.fn()
  const connection = new RemoteServerConnection({ onState })
  let disconnect: (() => void) | undefined
  await connection.connect('ws://example.invalid', 'test', { async open() {
    return {
      addEventListener(type, callback) { if (type === 'close') disconnect = () => callback({ code }) },
      send() {}, close() {},
    }
  } }, new AbortController().signal)
  disconnect!()
  expect(connection.currentState()).toBe('CLOSED')
  expect(onState.mock.calls.at(-1)?.[1]).toBe(cause)
})

it.each(['protocol', 'read', 'write'] as const)('only marks transport I/O as recoverable on %s failure', async failure => {
  const onState = vi.fn()
  const connection = new RemoteServerConnection({ onState })
  let fail: (() => void) | undefined
  await connection.connect('ws://example.invalid', 'test', { async open() {
    return {
      addEventListener(type, callback) { if (type === 'error') fail = () => callback(failure === 'protocol' ? { code: 1002 } : {}) },
      async send() { throw new Error('broken stream') },
      close() {},
    }
  } }, new AbortController().signal)
  if (failure === 'write') {
    await expect(connection.sendRelay({ v: 1, kind: 'data', linkId: 'rln_01ARZ3NDEKTSV4RRFFQ69G5FAV', seq: 1, payload: new Uint8Array(24) }))
      .rejects.toThrow('broken stream')
  } else fail!()
  expect(connection.currentState()).toBe('CLOSED')
  expect(onState.mock.calls.at(-1)?.[1]).toBe(failure === 'protocol' ? undefined : 'ENT_REMOTE_NETWORK')
})

it('routes WS and WSS through trusted CONNECT proxies without disclosing credentials on failure', async () => {
  const proxy = createServer()
  const targets: string[] = []
  proxy.on('connect', (request, socket) => {
    targets.push(request.url!)
    expect(request.headers.authorization).toBeUndefined()
    expect(request.headers['proxy-authorization']).toMatch(/^Basic /)
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const address = proxy.address()
  if (!address || typeof address === 'string') throw new Error('listener unavailable')
  const server = 'http://example:proxy-secret@127.0.0.1:' + address.port
  const environment = createLaunchEnvironmentSnapshot([
    { source: 'process', values: { HTTP_PROXY: server, https_proxy: server, NO_PROXY: '.internal.invalid:443' } },
    { source: 'project-env', values: { http_proxy: 'http://127.0.0.1:1', no_proxy: '*' } },
  ])
  const factory = createNodeRemoteSocketFactory(environment)
  try {
    for (const target of ['ws://platform.invalid', 'wss://platform.invalid']) {
      await expect(factory.open(target, 'access-secret', AbortSignal.timeout(2500))).rejects.toThrow(/^ENT_PERMISSION_DENIED$/)
    }
    await expect(factory.open('wss://platform.internal.invalid', 'test', AbortSignal.timeout(1500))).rejects.toThrow()
    expect(targets).toEqual(['platform.invalid:80', 'platform.invalid:443'])
  } finally { proxy.close() }
})
