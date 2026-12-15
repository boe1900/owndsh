import { it, expect, vi } from 'vitest'
import { remoteProtocolSha256, type RemoteDevice } from '@owndsh/contracts'
import { encodeKey, generateNoiseKeyPair } from '@owndsh/remote-core'
import type { CredentialKey, CredentialProvider, CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { EnterprisePlatformStatus } from '@owndsh/platform-client'
import { nativeGatewayFixture } from './remote-carrier-fixture.js'
import { WorkspaceRuntime } from '../src/remote/workspace-runtime.js'
import { remoteFrameId } from '../src/remote/secure-link.js'
import type { RemoteSocketLike } from '../src/remote/server-connection.js'

it('keeps Host off by default, preserves identity across explicit re-enable and disposes presence', async () => {
  const records = new Map<CredentialKey, CredentialRecord>()
  const credentials: Pick<CredentialProvider, 'modifyRecord'> = {
    async modifyRecord(key, mutate) { const next = await mutate(records.get(key)); if (next) records.set(key, structuredClone(next)); return records.get(key) },
  }
  const frames: unknown[] = []
  const sockets: RemoteSocketLike[] = []
  const closed = vi.fn()
  const factory = { open: async () => {
    let receive: ((event: { data?: unknown }) => void) | undefined
    const socket: RemoteSocketLike = {
      close: closed,
      addEventListener(type, listener) { if (type === 'message') receive = listener },
      send(data) {
        if (typeof data !== 'string') throw new Error('expected a control message')
        const frame = JSON.parse(data)
        frames.push(frame)
        if (frame.type === 'hello') queueMicrotask(() => receive?.({ data: JSON.stringify({ v: 1, type: 'hello.ack', id: remoteFrameId(), ts: Date.now(), payload: { peerRole: 'host', relayOnly: false, protocolSha256: remoteProtocolSha256 } }) }))
      },
    }
    sockets.push(socket)
    return socket
  } }
  let notify: ((status: EnterprisePlatformStatus) => void) | undefined
  let status: EnterprisePlatformStatus = { state: 'READY', bundleVersion: 'test', platformUrl: 'https://own.example', transport: 'webServer.register' }
  const platform = {
    status: () => status,
    bootstrap: () => ({ user: { id: '1' } }),
    subscribe(listener: (value: EnterprisePlatformStatus) => void) { notify = listener; return () => { notify = undefined } },
    async remoteSession() { return { platformUrl: 'https://own.example', accessToken: 'private', deviceId: '2', installationId: 'installation' } },
    async request() { throw new Error('unused') },
    markDeviceRevoked() { status = { ...status, state: 'DEVICE_REVOKED' }; notify?.(status) },
  }
  const runtime = new WorkspaceRuntime({ credentials, ...nativeGatewayFixture(), webServer: { getOrigin: () => 'http://127.0.0.1' }, workspaceRegistry: { list: () => [] } }, platform, factory)
  try {
    runtime.start()
    await new Promise(resolve => setTimeout(resolve, 1))
    expect(sockets).toHaveLength(0)
    runtime.setHostEnabled(true)
    await vi.waitFor(() => expect(frames).toHaveLength(2))
    expect(sockets).toHaveLength(1)
    runtime.setHostEnabled(false)
    expect(closed).toHaveBeenCalledOnce()
    runtime.setHostEnabled(true)
    await vi.waitFor(() => expect(sockets).toHaveLength(2))
    expect(records.size).toBe(1)
    platform.markDeviceRevoked()
    expect(closed).toHaveBeenCalledTimes(2)
  } finally { runtime.dispose() }
})

it('loads later device pages and rejects truncated or cyclic directories', async () => {
  const device = (id: string): RemoteDevice => ({ deviceId: id, installationId: '11111111-1111-4111-8111-111111111111',
    name: `Device ${id}`, platform: 'web', status: 'ACTIVE', online: true, remoteEnabled: true,
    capabilities: ['remote.connect'], capabilityRevision: 1, revision: 1, lastPresenceAt: null })
  let cycle = false
  const paths: string[] = []
  const runtime = new WorkspaceRuntime({
    credentials: { async modifyRecord() { throw new Error('unused') } },
    ...nativeGatewayFixture(), webServer: { getOrigin: () => 'http://127.0.0.1' }, workspaceRegistry: { list: () => [] },
  }, {
    status: () => ({ state: 'READY', bundleVersion: 'test', platformUrl: 'https://own.example', transport: 'webServer.register' }),
    bootstrap: () => ({ user: { id: '1' } }), subscribe: () => () => {}, markDeviceRevoked() {},
    async remoteSession() { throw new Error('unused') },
    async request(path) {
      paths.push(String(path))
      const second = new URL(path, 'http://localhost').searchParams.has('cursor')
      return Response.json({ data: { items: [device(second ? '3' : '2')],
        page: { hasMore: !second || cycle, limit: 100, nextCursor: !second || cycle ? 'next-cursor-for-test' : null } },
      requestId: 'req_01ARZ3NDEKTSV4RRFFQ69G5FAV' })
    },
  }, { async open() { throw new Error('unused') } })
  try {
    expect((await runtime.devices()).map(item => item.deviceId)).toEqual(['2', '3'])
    expect(paths).toEqual(['/enterprise/api/v1/remote/devices?limit=100', '/enterprise/api/v1/remote/devices?limit=100&cursor=next-cursor-for-test'])
    cycle = true
    await expect(runtime.devices()).rejects.toThrow('ENT_REMOTE_PROTOCOL')
  } finally { runtime.dispose() }
})

it.each(['error', 'connect.reject'])('preserves the busy reason from a %s control frame and releases the rejected socket', async type => {
  const linkId = remoteFrameId('rln')
  const closed = vi.fn()
  const runtime = new WorkspaceRuntime({
    credentials: { async modifyRecord() { throw new Error('unused') } },
    ...nativeGatewayFixture(), webServer: { getOrigin: () => 'http://127.0.0.1' }, workspaceRegistry: { list: () => [] },
  }, {
    status: () => ({ state: 'READY', bundleVersion: 'test', platformUrl: 'https://own.example', transport: 'webServer.register' }),
    bootstrap: () => ({ user: { id: '1' } }), subscribe: () => () => {}, markDeviceRevoked() {},
    async remoteSession() { return { platformUrl: 'https://own.example', accessToken: 'test-only', deviceId: '2', installationId: 'installation' } },
    async request() { return Response.json({ data: {
      ticket: 'test-only-ticket'.repeat(3), linkId, deviceId: '3', expiresAt: new Date(Date.now() + 60_000).toISOString(),
      iceServers: [], hostPublicKey: encodeKey(generateNoiseKeyPair().publicKey),
    }, requestId: 'req_01ARZ3NDEKTSV4RRFFQ69G5FAV' }) },
  }, { async open() {
    let receive: ((event: { data?: unknown }) => void) | undefined
    return {
      close: closed,
      addEventListener(event, listener) { if (event === 'message') receive = listener },
      send(data) {
        if (typeof data !== 'string') throw new Error('expected a control message')
        const frame = JSON.parse(data)
        const payload = frame.type === 'hello'
          ? { peerRole: 'controller', relayOnly: false, protocolSha256: remoteProtocolSha256 }
          : type === 'error' ? { code: 'ENT_REMOTE_BUSY', message: 'private server diagnostic' } : { linkId, code: 'ENT_REMOTE_BUSY' }
        if (frame.type === 'hello' || frame.type === 'connect.request') queueMicrotask(() => receive?.({ data: JSON.stringify({
          v: 1, type: frame.type === 'hello' ? 'hello.ack' : type, id: remoteFrameId(), ts: Date.now(), payload,
        }) }))
      },
    }
  } })
  try {
    await expect(runtime.connect('3')).rejects.toThrow('ENT_REMOTE_BUSY')
    expect(closed).toHaveBeenCalledOnce()
  } finally { runtime.dispose() }
})

function recoveryFixture(dropAfterHello = false) {
  let status: EnterprisePlatformStatus = { state: 'READY', bundleVersion: 'test', platformUrl: 'https://own.example', transport: 'webServer.register' }
  let notify: ((status: EnterprisePlatformStatus) => void) | undefined
  function change(state: EnterprisePlatformStatus['state']) {
    status = { ...status, state }
    notify?.(status)
  }
  let accessToken = 'test-only'
  const attempts: number[] = []
  const states: string[] = []
  const rejects: unknown[] = []
  let deliver: (data: unknown) => void = () => { throw new Error('no socket') }
  let disconnect: (code?: number) => void = () => { throw new Error('no socket') }
  const runtime = new WorkspaceRuntime({
    ...nativeGatewayFixture(), webServer: { getOrigin: () => 'http://127.0.0.1' }, workspaceRegistry: { list: () => [] },
    credentials: { async modifyRecord(_key, mutate) { return mutate(undefined) } },
  }, {
    status: () => status, bootstrap: () => ({ user: { id: '1' } }),
    subscribe(listener) { notify = listener; return () => { notify = undefined } },
    async remoteSession() { return { platformUrl: 'https://own.example', accessToken, deviceId: '2', installationId: 'installation' } },
    async request() { throw new Error('unused') },
    markDeviceRevoked() { change('DEVICE_REVOKED') },
  }, {
    async open() {
      attempts.push(Date.now())
      let receive: ((event: { data?: unknown }) => void) | undefined
      return {
        close() {},
        addEventListener(type, listener) {
          if (type === 'close') disconnect = (code = 1006) => listener({ code })
          if (type === 'message') {
            receive = listener
            deliver = data => listener({ data })
          }
        },
        send(data) {
          if (typeof data !== 'string') throw new Error('expected a control message')
          const frame = JSON.parse(data)
          if (frame.type === 'connect.reject') rejects.push(frame.payload)
          if (frame.type === 'presence.update') states.push(frame.payload.state)
          if (frame.type === 'hello') queueMicrotask(() => {
            receive?.({ data: {
              v: 1, type: 'hello.ack', id: remoteFrameId(), ts: Date.now(), payload: { peerRole: 'host', relayOnly: false, protocolSha256: remoteProtocolSha256 },
            } })
            if (dropAfterHello) disconnect()
          })
        },
      }
    },
  })
  runtime.start()
  runtime.setHostEnabled(true)
  return { attempts, states, change, rejects, deliver: (data: unknown) => deliver(data), disconnect: (code?: number) => disconnect(code), runtime, renew() { accessToken = 'new-session' } }
}

it('keeps only one retry if hello.ack and disconnect arrive in the same turn', async () => {
  vi.useFakeTimers({ now: 0 })
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
  const f = recoveryFixture(true)
  try {
    await vi.advanceTimersByTimeAsync(5250)
    expect(f.attempts).toEqual([0, 750, 2250, 5250])
    expect(f.states).toEqual([])
    expect(vi.getTimerCount()).toBe(1)
    f.runtime.dispose()
    expect(vi.getTimerCount()).toBe(0)
  } finally { f.runtime.dispose(); random.mockRestore(); vi.useRealTimers() }
})

it('backs off short-lived READY sockets despite repeated platform notifications and resets after stable service', async () => {
  vi.useFakeTimers({ now: 1000 })
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
  const f = recoveryFixture()
  try {
    await vi.advanceTimersByTimeAsync(0)
    for (const delay of [750, 1500, 3000]) {
      const count = f.attempts.length
      f.disconnect()
      f.change('READY')
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(f.attempts).toHaveLength(count)
      await vi.advanceTimersByTimeAsync(1)
      expect(f.attempts).toHaveLength(count + 1)
    }
    await vi.advanceTimersByTimeAsync(25_000)
    f.disconnect()
    await vi.advanceTimersByTimeAsync(750)
    expect(f.attempts).toEqual([1000, 1750, 3250, 6250, 32000])
    f.disconnect()
    f.runtime.setHostEnabled(false)
    expect(vi.getTimerCount()).toBe(0)
  } finally { f.runtime.dispose(); random.mockRestore(); vi.useRealTimers() }
})

it.each(['SIGNED_OUT', 'DEVICE_REVOKED'] as const)('recovers during transient refresh and cancels retry on %s', async terminal => {
  vi.useFakeTimers()
  const f = recoveryFixture()
  try {
    await vi.advanceTimersByTimeAsync(0)
    f.change('REFRESHING')
    f.disconnect()
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.states.at(-1)).toBe('REFRESHING')
    expect(f.attempts).toHaveLength(2)
    f.disconnect()
    f.change(terminal)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.attempts).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  } finally { f.runtime.dispose(); vi.useRealTimers() }
})

it('does not redial a rejected session after a 4003 close, but accepts a renewed platform session', async () => {
  vi.useFakeTimers()
  const f = recoveryFixture()
  try {
    await vi.advanceTimersByTimeAsync(0)
    f.disconnect(4003)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(f.attempts).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    f.renew()
    f.change('READY')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.attempts).toHaveLength(2)
  } finally { f.runtime.dispose(); vi.useRealTimers() }
})

it('rejects a changed host identity before opening a recovery socket', async () => {
  const open = vi.fn(async () => { throw new Error('unexpected socket') })
  const runtime = new WorkspaceRuntime({
    credentials: { async modifyRecord() { throw new Error('unused') } },
    ...nativeGatewayFixture(), webServer: { getOrigin: () => 'http://127.0.0.1' }, workspaceRegistry: { list: () => [] },
  }, {
    status: () => ({ state: 'READY', bundleVersion: 'test', platformUrl: 'https://own.example', transport: 'webServer.register' }),
    bootstrap: () => ({ user: { id: '1' } }), subscribe: () => () => {}, markDeviceRevoked() {},
    async remoteSession() { return { platformUrl: 'https://own.example', accessToken: 'test-only', deviceId: '2', installationId: 'installation' } },
    async request() { return Response.json({ data: {
      ticket: 'test-only-ticket'.repeat(3), linkId: remoteFrameId('rln'), deviceId: '3', expiresAt: new Date(Date.now() + 60_000).toISOString(),
      iceServers: [], hostPublicKey: encodeKey(generateNoiseKeyPair().publicKey),
    }, requestId: 'req_01ARZ3NDEKTSV4RRFFQ69G5FAV' }) },
  }, { open })
  try {
    await expect(runtime.connect('3', undefined, encodeKey(generateNoiseKeyPair().publicKey), true)).rejects.toThrow('ENT_REMOTE_DENIED')
    expect(open).not.toHaveBeenCalled()
  } finally { runtime.dispose() }
})


it('rejects a resume for a missing link on the replacement presence socket', async () => {
  vi.useFakeTimers()
  const f = recoveryFixture()
  try {
    await vi.advanceTimersByTimeAsync(0)
    f.disconnect(1006)
    await vi.advanceTimersByTimeAsync(1000)
    const linkId = remoteFrameId('rln')
    f.deliver({ v: 1, type: 'connection.resume', id: remoteFrameId(), ts: Date.now(),
      payload: { linkId, leaseId: crypto.randomUUID(), controllerId: remoteFrameId('ctl'), deviceId: '2' } })
    expect(f.rejects).toEqual([{ linkId, code: 'ENT_REMOTE_UNAVAILABLE' }])
  } finally { f.runtime.dispose(); vi.useRealTimers() }
})

it.each(['ENT_REMOTE_UNAVAILABLE', 'ENT_PERMISSION_DENIED'])('reports the ticket error code %s to recovery', async code => {
  const runtime = new WorkspaceRuntime({
    credentials: { async modifyRecord() { throw new Error('unused') } },
    ...nativeGatewayFixture(), webServer: { getOrigin: () => 'http://127.0.0.1' }, workspaceRegistry: { list: () => [] },
  }, {
    status: () => ({ state: 'READY', bundleVersion: 'test', platformUrl: 'https://own.example', transport: 'webServer.register' }),
    bootstrap: () => ({ user: { id: '1' } }), subscribe: () => () => {}, markDeviceRevoked() {},
    async remoteSession() { return { platformUrl: 'https://own.example', accessToken: 'test-only', deviceId: '2', installationId: 'installation' } },
    async request() { throw Object.assign(new Error('platform request failed'), { code }) },
  }, { async open() { throw new Error('unexpected socket') } })
  try { await expect(runtime.connect('3')).rejects.toThrow(code) }
  finally { runtime.dispose() }
})
