import { describe, expect, it, vi } from 'vitest'
import { createRemoteLocalApi, readRemoteView, remoteDeviceUnavailable, remoteFailureMessage, RemoteLocalApiError } from '../src/remote-api.js'

const view = {
  viewId: 'abcdefghijklmnop', deviceId: '11', name: '办公室 Mac', authority: 'tenant/user/device-b/v1', localUrl: '/',
  stateUrl: '/enterprise/api/v1/local/remote/views/abcdefghijklmnop/state',
  reconnectUrl: '/enterprise/api/v1/local/remote/views/abcdefghijklmnop/reconnect',
} as const
const device = {
  deviceId: '11', installationId: '22222222-2222-4222-8222-222222222222',
  name: '办公室 Mac', platform: 'darwin', status: 'ACTIVE', online: true, remoteEnabled: true,
  capabilities: ['remote.connect'], capabilityRevision: 1, revision: 1, lastPresenceAt: null,
} as const
const signal = new AbortController().signal
const response = (data: unknown): Response => new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } })

describe('remote view boundary', () => {
  it('only treats a root page without metadata as local', () => {
    expect(readRemoteView(undefined, '/')).toEqual({ kind: 'local' })
    expect(readRemoteView(undefined, '/enterprise/remote/views/abcdefghijklmnop/')).toEqual({ kind: 'invalid' })
    expect(readRemoteView(view, '/enterprise/remote/views/abcdefghijklmnop/')).toEqual({ kind: 'remote', view })
    expect(readRemoteView(view, '/')).toEqual({ kind: 'invalid' })
  })
  it.each([
    { ...view, secret: 'not-allowed' }, { ...view, localUrl: '//other.invalid' },
    { ...view, stateUrl: '//other.invalid/state' }, { ...view, reconnectUrl: '/api/reconnect' },
    { ...view, viewId: '../escape' },
  ])('fails closed for invalid metadata', metadata => {
    expect(readRemoteView(metadata, '/enterprise/remote/views/abcdefghijklmnop/')).toEqual({ kind: 'invalid' })
  })
})

describe('remote local API', () => {
  it('sends fixed same-origin requests and only exposes validated device facts', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ enabled: false }))
      .mockResolvedValueOnce(response({ items: [device] })).mockResolvedValueOnce(response({ enabled: true }))
      .mockResolvedValueOnce(response({ url: '/enterprise/remote/views/abcdefghijklmnop/' }))
    const api = createRemoteLocalApi(request)
    expect(await api.status(signal)).toBe(false)
    expect(await api.devices(signal)).toEqual([device])
    expect(await api.setEnabled(true, signal)).toBe(true)
    expect(await api.open(device.deviceId, signal)).toBe('/enterprise/remote/views/abcdefghijklmnop/')
    expect(request.mock.calls.map(call => call[0])).toEqual([
      '/enterprise/api/v1/local/remote/status', '/enterprise/api/v1/local/remote/devices',
      '/enterprise/api/v1/local/remote/enabled', '/enterprise/api/v1/local/remote/views',
    ])
    for (const [, init] of request.mock.calls) expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal })
    expect(request.mock.calls[2]?.[1]?.body).toBe('{"enabled":true}')
    expect(request.mock.calls[3]?.[1]?.body).toBe(JSON.stringify({ deviceId: device.deviceId }))
  })
  it.each(['https://other.invalid/', '//other.invalid/', '/enterprise/remote/views/../', '/enterprise/remote/views/abcdefghijklmnop/?x=1', '/'])('rejects an unsafe view URL %s', async url => {
    const api = createRemoteLocalApi(vi.fn<typeof fetch>().mockResolvedValue(response({ url })))
    await expect(api.open(device.deviceId, signal)).rejects.toBeInstanceOf(RemoteLocalApiError)
  })
  it('accepts a new isolated view after reconnect', async () => {
    const api = createRemoteLocalApi(vi.fn<typeof fetch>().mockResolvedValue(response({ url: '/enterprise/remote/views/qrstuvwxyzABCDEF/' })))
    await expect(api.reconnect(view, signal)).resolves.toBe('/enterprise/remote/views/qrstuvwxyzABCDEF/')
  })
  it.each(['open', 'reconnect'])('shows a validated busy response when %s fails', async action => {
    const api = createRemoteLocalApi(vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'ENT_REMOTE_BUSY' } }, { status: 409 })))
    const result = action === 'open' ? api.open(device.deviceId, signal) : api.reconnect(view, signal)
    const error = await result.catch((error: unknown) => error)
    expect(error).toMatchObject({ kind: 'busy', message: 'busy' })
    expect(remoteFailureMessage(error)).toBe('该设备正在被其他页面使用，请先关闭原连接后重试。')
  })
  it.each([
    { status: 409, body: '{"error":{"code":"ENT_REMOTE_UNAVAILABLE"}}' },
    { status: 409, body: '{"error":{"code":"ENT_REMOTE_BUSY","message":"private diagnostic"}}' },
    { status: 409, body: '{"error":{"code":"ENT_REMOTE_BUSY"},"secret":"private diagnostic"}' },
    { status: 409, body: 'invalid json' },
    { status: 503, body: '{"error":{"code":"ENT_REMOTE_BUSY"}}' },
    { status: 401, body: '{"error":{"code":"ENT_REMOTE_BUSY"}}' },
    { status: 403, body: 'private diagnostic' },
  ])('keeps HTTP $status failures generic or unauthorized unless busy is strictly verified', async ({ status, body }) => {
    const api = createRemoteLocalApi(vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status })))
    const error: unknown = await api.open(device.deviceId, signal).catch((error: unknown) => error)
    const unauthorized = status === 401 || status === 403
    expect(error).toMatchObject({ kind: unauthorized ? 'unauthorized' : 'unavailable' })
    expect(remoteFailureMessage(error)).toBe(unauthorized ? '登录状态已失效，请返回本机重新登录。' : '暂时无法连接远程服务，请稍后重试。')
  })
  it('keeps network failures generic and does not expose their content', async () => {
    const api = createRemoteLocalApi(vi.fn<typeof fetch>().mockRejectedValue(new Error('private diagnostic')))
    const error: unknown = await api.open(device.deviceId, signal).catch((error: unknown) => error)
    expect(remoteFailureMessage(error)).toBe('暂时无法连接远程服务，请稍后重试。')
  })
  it('rejects unknown device fields and never exposes server error content', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(response({ items: [{ ...device, token: 'secret' }] }))
      .mockResolvedValueOnce(new Response('private diagnostic', { status: 403 }))
    const api = createRemoteLocalApi(request)
    await expect(api.devices(signal)).rejects.toMatchObject({ kind: 'invalid' })
    await expect(api.status(signal)).rejects.toMatchObject({ kind: 'unauthorized', message: 'unauthorized' })
  })
  it('distinguishes offline, disabled and unsupported devices before opening', () => {
    const ready = { ...device, capabilities: ['remote.connect'] } satisfies Parameters<typeof remoteDeviceUnavailable>[0]
    expect(remoteDeviceUnavailable(ready)).toBeUndefined()
    expect(remoteDeviceUnavailable({ ...ready, online: false })).toBe('离线')
    expect(remoteDeviceUnavailable({ ...ready, remoteEnabled: false })).toBe('未开启远程访问')
    expect(remoteDeviceUnavailable({ ...ready, capabilities: [] })).toBe('不支持远程工作区')
  })
})

it('fetches only requested connection details and sends a same-origin resume notification', async () => {
  const data = { recoveries: 2, stats: { route: 'p2p', direct: 'active', sentBytes: 1, receivedBytes: 2, rttMs: 40, queueDepth: 0, connectedMs: 9000 } }
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(response(data)).mockResolvedValueOnce(response({}))
    .mockResolvedValueOnce(response({ ...data, stats: { ...data.stats, address: 'private' } }))
  const api = createRemoteLocalApi(request)
  await expect(api.diagnostics(view, signal)).resolves.toEqual(data)
  await api.resume(view, true, signal)
  expect(request.mock.calls[0]?.[0]).toBe('/enterprise/api/v1/local/remote/views/abcdefghijklmnop/diagnostics')
  expect(request.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{"networkChanged":true}' })
  await expect(api.diagnostics(view, signal)).rejects.toBeInstanceOf(RemoteLocalApiError)
})
