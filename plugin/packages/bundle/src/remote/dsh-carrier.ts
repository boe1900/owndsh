import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import type { Logger } from '@deepseek-ai/cordis'
import type { TypertGateway } from '@deepseek-ai/dsh-api-gateway'
import { clientRequestSchema, type HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { DSH_CARRIER_VERSION, MUX_TRANSFER_PATH_PREFIX, safeHeaders, safeResponseHeaders, type DshCarrier } from '@owndsh/remote-core'
export { DSH_CARRIER_VERSION, safeHeaders } from '@owndsh/remote-core'
import { z } from 'zod'
import { createEgoPolicy, type EgoContext } from './ego-policy.js'
import { EGO_PREFIX, EGO_BODY_LIMIT } from '@owndsh/contracts'
import { authorizeFilePayload, authorizeSearchPayload, authorizeOfficePayload, authorizeMedia, dshPath, DSH_UNARY_ENDPOINTS, type WorkspaceCatalog } from './dsh-policy.js'
import { UPLOAD_PATH, mediaRange, uploadStream } from './dsh-files.js'
import { DshStreamMux } from './dsh-stream-mux.js'

export interface DshCarrierContext extends EgoContext {
  readonly connection: Pick<HostConnectionHandle, 'createPeer' | 'createSharedFetchHandler'> & {
    readonly authentication: Pick<HostConnectionHandle['authentication'], 'register'>
  }
  readonly typertGateway: Pick<TypertGateway, 'wireStream'>
  readonly webServer: { getOrigin(): string }
  readonly workspaceRegistry: WorkspaceCatalog
  readonly logger?: Pick<Logger, 'info'>
}
export type { DshCarrier, DshFetchInit, RemoteDshMux } from '@owndsh/remote-core'

export async function openDshCarrier(ctx: DshCarrierContext, signal: AbortSignal): Promise<DshCarrier> {
  const require = createRequire(import.meta.url)
  for (const name of ['@deepseek-ai/dsh-client-connection', '@deepseek-ai/dsh-api-gateway', '@deepseek-ai/dsh-host-webserver']) {
    const manifest = z.object({ version: z.literal(DSH_CARRIER_VERSION) }).safeParse(require(`${name}/package.json`))
    if (!manifest.success) throw new Error('ENT_REMOTE_DSH_VERSION')
  }
  const origin = new URL(ctx.webServer.getOrigin())
  if (!['http:', 'https:'].includes(origin.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) throw new Error('ENT_REMOTE_LOOPBACK_REQUIRED')
  signal.throwIfAborted()
  const api = ctx.connection.createSharedFetchHandler('/api')
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' })
  const dispatch = (request: Request) => api.fetch(request, peer)
  const lifetime = new AbortController()
  const combined = AbortSignal.any([signal, peer.signal, lifetime.signal])
  const ego = createEgoPolicy(ctx, async (path, method, body, requestSignal) => {
    // Ego 0.9.14 在 WebServer 直接挂载路由，注册仅本次请求可用的凭据。
    const key = 'x-owndsh-ego'
    const nonce = randomUUID()
    // dsh 0.3 的 WebServer 用 http://x 解析请求目标，Connection 将完整 href 传给验证器。
    const webTarget = new URL(path, 'http://x').href
    const unregister = ctx.connection.authentication.register({
      authenticate({ headers, url, method: verb }) {
        const value = headers instanceof Headers ? headers.get(key) : headers[key]
        if ((url === path || url === webTarget) && verb === method && value === nonce) return peer
        return undefined
      },
    })
    try {
      const response = await fetch(new URL(path, origin), {
        method, headers: { [key]: nonce, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: Buffer.from(body) } : {}), signal: requestSignal, redirect: 'manual',
      })
      if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw new Error('ENT_REMOTE_DENIED') }
      return new Response(response.body, { status: response.status, headers: safeHeaders(response.headers) })
    } finally {
      await unregister()
    }
  })
  const close = () => {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    void ego.close().finally(() => peer.dispose()).catch(() => {})
  }
  let claimed = false
  const mux = new DshStreamMux(ctx.typertGateway.wireStream, peer, ctx.workspaceRegistry, combined, close, (endpoint, kind, bytes) => {
    ctx.logger?.info('owndsh remote large stream response %s %s %d bytes', endpoint, kind, bytes)
  })
  return {
    signal: lifetime.signal,
    async fetch(path, init) {
      combined.throwIfAborted()
      const target = dshPath(path)
      if (target.pathname.startsWith(MUX_TRANSFER_PATH_PREFIX)) return mux.fetchTransfer(target, init)
      if (target.pathname === '/api/remoteClient/catalog') {
        if (init.method !== 'GET' || target.search || init.body) throw new Error('ENT_REMOTE_DENIED')
        return Response.json({ ego: await ego.available() })
      }
      if (target.pathname.startsWith(EGO_PREFIX)) {
        return ego.fetch(path, init.method, init.body ? await boundedBody(init.body, EGO_BODY_LIMIT) : undefined, init.signal)
      }
      const requestSignal = AbortSignal.any([combined, ...(init.signal ? [init.signal] : [])])
      requestSignal.throwIfAborted()
      let body = init.body
      if (target.pathname === UPLOAD_PATH) {
        body = uploadStream(ctx.workspaceRegistry, target, init, requestSignal)
      } else if (target.pathname === '/api/file') {
        if (!['GET', 'HEAD'].includes(init.method) || init.body) throw new Error('ENT_REMOTE_DENIED')
        await authorizeMediaUrl(ctx.workspaceRegistry, target)
      } else if (PLUGIN_DETAIL_IMAGE_FIELDS.has(target.pathname)) {
        authorizePluginDetailImage(target, init.method, init.body !== undefined)
      } else if (target.pathname === '/api/session.markdown') {
        const sessionId = target.searchParams.get('sessionId')
        if (!['GET', 'HEAD'].includes(init.method) || init.body || target.searchParams.size !== 1
          || sessionId === null || sessionId.trim().length === 0 || sessionId.length > 1024
          || /[\u0000-\u001f\u007f-\u009f]/u.test(sessionId)) throw new Error('ENT_REMOTE_DENIED')
      } else if (init.method !== 'POST' || target.search || !DSH_UNARY_ENDPOINTS.has(target.pathname.slice(5))) throw new Error('ENT_REMOTE_DENIED')
      const headers = safeHeaders(new Headers(init.headers))
      if (target.pathname.startsWith('/api/workspaceFiles/') || target.pathname.startsWith('/api/officeToPdf/')) {
        const bytes = await boundedBody(body, 65_536)
        const envelope = clientRequestSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
        if (envelope.method !== target.pathname.slice(5)) throw new Error('ENT_REMOTE_DENIED')
        if (envelope.method === 'officeToPdf/render') await authorizeOfficePayload(ctx.workspaceRegistry, envelope.payload)
        else if (envelope.method === 'workspaceFiles/search') await authorizeSearchPayload(ctx.workspaceRegistry, envelope.payload)
        else if (envelope.method.startsWith('workspaceFiles/')) await authorizeFilePayload(ctx.workspaceRegistry, envelope.payload)
        body = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } })
      }
      const request = new Request(new URL(target.pathname + target.search, origin), {
        method: init.method, headers, redirect: 'manual',
        signal: requestSignal,
        ...(body === undefined ? {} : { body, duplex: 'half' }),
      })
      const result = target.pathname === '/api/file'
        ? await fetchVersionedMedia(request, origin, ctx.workspaceRegistry, dispatch) : await dispatch(request)
      if (result.status >= 300 && result.status < 400) { await result.body?.cancel(); throw new Error('ENT_REMOTE_DENIED') }
      return new Response(result.body, { status: result.status, headers: safeResponseHeaders(result.headers) })
    },
    async openMux() { combined.throwIfAborted(); if (claimed) throw new Error('ENT_REMOTE_MUX_BUSY'); claimed = true; return mux },
    close,
  }
}


const PLUGIN_DETAIL_IMAGE_FIELDS = new Map<string, readonly string[]>([
  ['/api/plugin-manager/detail-file', ['bundle', 'document', 'path']],
  ['/api/plugin-market/detail-file', ['document', 'path']],
])
const MAX_PLUGIN_DETAIL_QUERY_LENGTH = 8192

function authorizePluginDetailImage(url: URL, method: string, hasBody: boolean): void {
  const required = PLUGIN_DETAIL_IMAGE_FIELDS.get(url.pathname)
  const keys = [...url.searchParams.keys()]
  if (!required || method !== 'GET' || hasBody || new Set(keys).size !== keys.length
    || required.some(key => !url.searchParams.has(key))) throw new Error('ENT_REMOTE_DENIED')
  for (const [key, value] of url.searchParams) {
    if ((!required.includes(key) && !(key === 'sources' && required.includes('bundle')))
      || value.trim().length === 0 || value.length > MAX_PLUGIN_DETAIL_QUERY_LENGTH
      || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) throw new Error('ENT_REMOTE_DENIED')
  }
}

async function authorizeMediaUrl(catalog: WorkspaceCatalog, url: URL): Promise<void> {
  const keys = [...url.searchParams.keys()]
  if (url.pathname !== '/api/file' || url.hash || keys.some(key => !['path', 'v', 'load'].includes(key))
    || new Set(keys).size !== keys.length) throw new Error('ENT_REMOTE_DENIED')
  const load = url.searchParams.get('load')
  if (load !== null && (!/^[1-9]\d*$/u.test(load) || !Number.isSafeInteger(Number(load)))) throw new Error('ENT_REMOTE_DENIED')
  for (const key of ['v']) {
    const value = url.searchParams.get(key)
    if (value !== null && (value.length === 0 || value.length > 1024 || /[\u0000-\u001f]/u.test(value))) throw new Error('ENT_REMOTE_DENIED')
  }
  await authorizeMedia(catalog, url.searchParams.get('path') ?? '')
}

/** 只跟随官方同文件版本重定向，Location 留在 Host。 */
async function fetchVersionedMedia(request: Request, origin: URL, catalog: WorkspaceCatalog, dispatch: (request: Request) => Promise<Response>): Promise<Response> {
  const path = new URL(request.url).searchParams.get('path')
  const visited = new Set<string>()
  for (let hop = 0; hop < 4; hop++) {
    const target = new URL(request.url)
    if (target.origin !== origin.origin || target.username || target.password || target.searchParams.get('path') !== path || visited.has(target.href)) throw new Error('ENT_REMOTE_DENIED')
    await authorizeMediaUrl(catalog, target)
    visited.add(target.href)
    const result = await dispatch(request)
    if (result.status < 300 || result.status >= 400) return mediaRange(result, request)
    const location = result.headers.get('location')
    await result.body?.cancel()
    if (result.status !== 302 || !location) throw new Error('ENT_REMOTE_DENIED')
    const next = new URL(location, target)
    if (!next.searchParams.has('v')) throw new Error('ENT_REMOTE_DENIED')
    request = new Request(next, { method: request.method, headers: request.headers, signal: request.signal, redirect: 'manual' })
  }
  throw new Error('ENT_REMOTE_DENIED')
}

async function boundedBody(body: ReadableStream<Uint8Array> | undefined, limit: number): Promise<Uint8Array> {
  if (!body) throw new Error('ENT_REMOTE_DENIED')
  const chunks: Uint8Array[] = []
  let length = 0
  for await (const chunk of body) {
    length += chunk.length
    if (length > limit) throw new Error('ENT_REMOTE_LIMIT')
    chunks.push(chunk)
  }
  const result = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length }
  return result
}
