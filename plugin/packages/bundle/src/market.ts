import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'
import type { WebServer } from '@deepseek-ai/dsh-host-webserver'
import type PluginMarket from '@deepseek-ai/dsh-plugin-market'
import { EnterprisePlatformError, isTrustedLocalRequest, type EnterprisePlatformService } from '@owndsh/platform-client'

const INDEX_PATH = '/enterprise/plugin-market/index.json'
const LOCAL_INDEX = /^\/enterprise\/plugin-market\/(?:[0-9a-f-]{36}\/)?index\.json$/
const NO_STORE = { 'cache-control': 'no-store' }
type Platform = Pick<EnterprisePlatformService, 'request' | 'status' | 'subscribe'>
type Market = Pick<PluginMarket, 'listIndexes' | 'setIndexes'>
type LocalServer = Pick<WebServer, 'port' | 'register'>

function proxyErrorStatus(error: unknown): number {
  if (error instanceof EnterprisePlatformError) {
    if (error.httpStatus === 401 || error.code === 'ENT_AUTH_REQUIRED' || error.code === 'ENT_AUTH_SESSION_EXPIRED') return 401
    if (error.httpStatus === 403 || error.code === 'ENT_DEVICE_REVOKED' || error.code === 'ENT_PERMISSION_DENIED') return 403
  }
  return 503
}

/** Host 市场用无 Cookie 的 fetch。每次登录给官方缓存独立地址，退出时撤掉整个路由。 */
function mountIndex(webServer: LocalServer, platform: Platform, port: number) {
  const path = `/enterprise/plugin-market/${randomUUID()}/index.json`
  const url = `http://127.0.0.1:${port}${path}`
  const lifetime = new AbortController()
  const unregister = webServer.register({
    kind: 'exact', path,
    auth: ({ method, url }) => method === 'GET' && !url.search ? 'anonymous' : 'deny',
    async handler(request, response) {
      const headers = request.headers
      if (request.url !== path || headers.host !== `127.0.0.1:${port}` || !isTrustedLocalRequest(request, { port })
        || headers.origin !== undefined || headers.referer !== undefined || headers['sec-fetch-site'] !== undefined
        || headers.cookie !== undefined || headers.authorization !== undefined) {
        response.writeHead(403, NO_STORE).end()
        return
      }
      try {
        const upstream = await platform.request(INDEX_PATH, { headers: { accept: 'application/json' }, signal: lifetime.signal })
        const body = Buffer.from(await upstream.arrayBuffer())
        lifetime.signal.throwIfAborted()
        response.writeHead(200, { ...NO_STORE, 'content-type': 'application/json', 'x-content-type-options': 'nosniff' }).end(body)
      } catch (error) {
        response.writeHead(proxyErrorStatus(error), NO_STORE).end()
      }
    },
  })
  return {
    url,
    dispose() {
      lifetime.abort()
      unregister()
    },
  }
}

function managedIndex(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === 'http:' && !url.search && !url.hash && !url.username && !url.password
    && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && LOCAL_INDEX.test(url.pathname)
}

function legacySources(profilePatch: string): string[] {
  const patches = loadOptionalPatches('dsh', profilePatch) ?? []
  if (patches.some(row => row.id === 'plugin-market')) return []
  const legacy = patches.findLast(row => row.id === 'owndsh-plugin-market')
  const indexes: unknown = legacy?.config?.indexes
  return Array.isArray(indexes) ? indexes.filter(url => typeof url === 'string') : []
}

/** 同步自有索引，保留用户添加的其他来源及顺序。 */
export function mountEnterpriseMarket(
  webServer: LocalServer, platform: Platform, market: Market, logger: Pick<Context['logger'], 'warn'>, profilePatch?: string,
) {
  let index: ReturnType<typeof mountIndex> | undefined
  let disposed = false
  let writing = false
  let pending = false
  const refresh = () => {
    if (disposed) return
    const { state } = platform.status()
    if (state === 'READY' || state === 'REFRESHING') {
      if (webServer.port === undefined) return
      index ??= mountIndex(webServer, platform, webServer.port)
    } else {
      index?.dispose()
      index = undefined
    }
    if (writing) { pending = true; return }
    void sync()
  }
  const sync = async () => {
    writing = true
    do {
      pending = false
      try {
        const sources = market.listIndexes().map(row => row.url)
        const configured = profilePatch && sources.length === 0 ? legacySources(profilePatch) : sources
        const next = configured.filter(source => !managedIndex(source))
        if (index) next.push(index.url)
        if (next.length !== sources.length || next.some((value, i) => value !== sources[i])) await market.setIndexes(next)
        profilePatch = undefined
      } catch {
        logger.warn('owndsh: plugin market index sync failed')
      }
    } while (!disposed && pending)
    writing = false
  }
  const unsubscribe = platform.subscribe(refresh)
  refresh()
  return {
    refresh,
    dispose() {
      disposed = true
      unsubscribe()
      index?.dispose()
    },
  }
}
