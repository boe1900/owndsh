import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyConnection, inject as connectionInject } from '@deepseek-ai/dsh-client-connection'
import { CarrierTunnel, MAX_REMOTE_UPLOAD_BYTES } from '@owndsh/remote-core'
import { expect, it, vi } from 'vitest'
import { openDshCarrier } from '../src/remote/dsh-carrier.js'
import { UPLOAD_PATH, mediaRange, uploadStream } from '../src/remote/dsh-files.js'
import { nativeGatewayFixture } from './remote-carrier-fixture.js'

const catalog = { list: () => [{ id: 'ws', path: resolve('.'), sessionIds: ['session'] }] }
const headers = { 'content-type': 'application/octet-stream' }
const path = UPLOAD_PATH + '?sessionId=session'
const url = (query: string) => new URL(UPLOAD_PATH + '?' + query, 'https://local.invalid')

it('streams a binary upload through the tunnel into an authenticated rc.1 Connection route once', async () => {
  const ctx = new Context()
  ctx.provide('typert', {})
  ctx.provide('remoteAccess', {})
  const fiber = ctx.plugin({ inject: connectionInject, apply: applyConnection })
  await fiber
  const lifetime = new AbortController()
  const accept = vi.fn(async (request: Request) => {
    const digest = createHash('sha256')
    for await (const chunk of request.body!) digest.update(chunk)
    return Response.json({ ok: true, digest: digest.digest('hex'), name: new URL(request.url).searchParams.get('name') })
  })
  const release = ctx.connection.fetch.register({ path: UPLOAD_PATH, methods: ['POST'], requestBody: 'streaming', fetch: accept })
  try {
    const carrier = await openDshCarrier({
      ...nativeGatewayFixture(), connection: ctx.connection, webServer: { getOrigin: () => 'http://127.0.0.1' },
      workspaceRegistry: catalog,
    }, lifetime.signal)
    const host: CarrierTunnel = new CarrierTunnel(async frame => client.receive(frame), lifetime.signal, carrier)
    const client = new CarrierTunnel(async frame => host.receive(frame), lifetime.signal)
    const data = Uint8Array.from({ length: 1_234_567 }, (_, i) => i & 255)
    const response = await client.fetch(path + '&name=%E4%B8%AD.pdf', { method: 'POST', headers, body: new Response(data).body! })
    expect(await response.json()).toEqual({ ok: true, digest: createHash('sha256').update(data).digest('hex'), name: '中.pdf' })
    expect(accept).toHaveBeenCalledOnce()
    await expect(client.fetch(UPLOAD_PATH + '?sessionId=unknown', { method: 'POST', headers, body: new Response(data).body! })).rejects.toThrow()
    expect(accept).toHaveBeenCalledOnce()
  } finally {
    lifetime.abort()
    await release()
    await fiber.dispose()
  }
})

it.each(['', 'sessionId=unknown', 'sessionId=session&path=test', 'sessionId=session&sessionId=unknown',
  'sessionId=session&name=..%2Fdir', 'sessionId=session&name=..%5Cdir', 'sessionId=session&mediaType=text/html'])(
  'denies unrelated sessions and unsafe metadata before reading %s', query => {
    const stream = new ReadableStream<Uint8Array>()
    expect(() => uploadStream(catalog, url(query), { method: 'POST', headers, body: stream }, new AbortController().signal)).toThrow('ENT_REMOTE_DENIED')
    expect(stream.locked).toBe(false)
  })

it('rejects uploads over the cap and cancels the source without collecting bytes', async () => {
  const cancel = vi.fn()
  const chunk = new Uint8Array(1024 * 1024)
  const stream = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(chunk) }, cancel })
  const body = uploadStream(catalog, url('sessionId=session&mediaType=image/png'), { method: 'POST', headers, body: stream }, new AbortController().signal)
  let total = 0
  await expect((async () => { for await (const block of body) total += block.length })()).rejects.toThrow('ENT_REMOTE_LIMIT')
  expect(total).toBe(MAX_REMOTE_UPLOAD_BYTES)
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce())
})

it.each([['bytes=2-5', 206, '2345', 'bytes 2-5/8'], ['bytes=-3', 206, '567', 'bytes 5-7/8'],
  ['bytes=6-', 206, '67', 'bytes 6-7/8'], ['bytes=8-', 416, '', 'bytes */8'], ['bytes=0-1,4-5', 416, '', 'bytes */8']] as const)(
  'slices a versioned official response for %s', async (range, status, expected, contentRange) => {
    const source = new ReadableStream<Uint8Array>({ start(controller) {
      for (const part of ['012', '345', '67']) controller.enqueue(new TextEncoder().encode(part))
      controller.close()
    } })
    const response = await mediaRange(new Response(source, { headers: { 'content-length': '8' } }), new Request('http://127.0.0.1/api/file', { headers: { range } }))
    expect(response.status).toBe(status)
    expect(response.headers.get('content-range')).toBe(contentRange)
    if (status === 206) expect(response.headers.get('content-length')).toBe(String(expected.length))
    expect(await response.text()).toBe(expected)
  })
