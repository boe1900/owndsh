import type { LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { HttpsProxyAgent } from 'https-proxy-agent'
import WebSocket from 'ws'
import type { RemoteSocketFactory, RemoteSocketLike } from './server-connection.js'

function bypassProxy(target: URL, noProxy: string): boolean {
  const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || /^127\./.test(host)) return true
  const port = target.port || (target.protocol === 'https:' ? '443' : '80')
  return noProxy.toLowerCase().split(/[,\s]+/).some(entry => {
    if (entry === '*') return true
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry)
    if (match?.[2] && match[2] !== port) return false
    const domain = (match?.[1] ?? entry).replace(/^\[|\]$/g, '').replace(/^\*?\./, '')
    return !!domain && (host === domain || host.endsWith('.' + domain))
  })
}

export function createNodeRemoteSocketFactory(environment?: LaunchEnvironmentSnapshot): RemoteSocketFactory {
  // Project .env files must never redirect an authenticated platform connection.
  const read = (name: string) => environment ? environment.getFrom(name, ['process'])?.value : process.env[name]
  const value = (name: string) => read(name.toLowerCase())?.trim() || read(name)?.trim()
  const http = value('HTTP_PROXY')
  const https = value('HTTPS_PROXY') || http
  const bypass = value('NO_PROXY') ?? ''
  return {
    open(url, accessToken, signal) {
      if (accessToken.trim() === '') return Promise.reject(new Error('remote access token is required'))
      if (signal.aborted) return Promise.reject(new DOMException('remote connection aborted', 'AbortError'))
      let parsed: URL
      try { parsed = new URL(url) } catch { return Promise.reject(new Error('remote websocket URL is invalid')) }
      if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
        return Promise.reject(new Error('remote websocket URL is invalid'))
      }
      const origin = new URL(parsed)
      origin.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:'
      return new Promise<RemoteSocketLike>((resolve, reject) => {
        let settled = false
        let socket: WebSocket
        try {
          const proxy = origin.protocol === 'https:' ? https : http
          let agent: HttpsProxyAgent<string> | false = false
          if (proxy && !bypassProxy(origin, bypass)) {
            const url = new URL(proxy)
            if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error()
            const headers: Record<string, string> = {}
            if (url.username || url.password) {
              const credentials = [url.username, url.password].map(decodeURIComponent).join(':')
              headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(credentials).toString('base64')
            }
            agent = new HttpsProxyAgent(url.origin, { headers, signal, negotiate: false })
          }
          socket = new WebSocket(url, { agent, origin: origin.origin, maxPayload: 100_000, perMessageDeflate: false, headers: { authorization: `Bearer ${accessToken}` } })
        } catch { reject(new Error('remote websocket configuration invalid')); return }
        const abort = () => {
          socket.close(1000, 'remote connection aborted')
          if (!settled) {
            settled = true
            reject(new DOMException('remote connection aborted', 'AbortError'))
          }
        }
        const cleanup = () => signal.removeEventListener('abort', abort)
        signal.addEventListener('abort', abort, { once: true })
        socket.on('open', () => {
          if (settled) return
          settled = true
          cleanup()
          resolve(adapt(socket))
        })
        socket.on('error', (error: NodeJS.ErrnoException) => {
          if (!settled) {
            settled = true
            cleanup()
            // ws reports a failed HTTP upgrade before any authenticated control frames exist.
            const status = Number(/^Unexpected server response: (\d{3})$/.exec(error.message)?.[1])
            if (status === 401 || status === 403) reject(new Error(status === 401 ? 'ENT_AUTH_REQUIRED' : 'ENT_PERMISSION_DENIED'))
            else if ([502, 503, 504].includes(status) || /^(ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE)$/.test(error.code ?? '')) {
              reject(new Error('ENT_REMOTE_NETWORK'))
            } else reject(new Error('remote websocket failed'))
          }
        })
        socket.on('close', () => {
          if (!settled) {
            settled = true
            cleanup()
            reject(new Error('ENT_REMOTE_NETWORK'))
          }
        })
      })
    },
  }
}

function adapt(socket: WebSocket): RemoteSocketLike {
  // Netty 回显控制帧的载荷。只接受当前探测的 pong，业务消息不代替双向连通性检查。
  let sequence = 0
  let outstanding: string | undefined
  function ping(confirm = false) {
    if (socket.readyState !== WebSocket.OPEN) return
    outstanding = String(++sequence)
    const deadline = Date.now() + 10_000
    timer = setTimeout(() => {
      // A suspended process cannot receive pongs. Confirm again after a late wakeup.
      if (!confirm || Date.now() > deadline + 2_000) ping(true)
      else socket.terminate()
    }, 10_000)
    timer.unref()
    socket.ping(outstanding)
  }
  let timer = setTimeout(ping, 15_000)
  timer.unref()
  socket.on('pong', (payload: Buffer) => {
    if (socket.readyState !== WebSocket.OPEN || payload.toString() !== outstanding) return
    outstanding = undefined
    clearTimeout(timer)
    timer = setTimeout(ping, 15_000)
    timer.unref()
  })
  socket.once('close', () => clearTimeout(timer))
  return {
    send: data => new Promise<void>((resolve, reject) => socket.send(data, error => error ? reject(error) : resolve())),
    close: (code, reason) => { clearTimeout(timer); socket.close(code, reason) },
    addEventListener: (type, listener) => {
      if (type === 'message') socket.on('message', (data, isBinary) => listener({ data: isBinary ? data : data.toString() }))
      else if (type === 'close') socket.on('close', code => listener({ code }))
      else socket.on('error', (error: NodeJS.ErrnoException) => {
        listener(error.code?.startsWith('WS_ERR_') ? { code: 1002 } : {})
      })
    },
  }
}
