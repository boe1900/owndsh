import type { HostRedirect } from './host.js'
import { PkceLoopbackError, type LoopbackCallback, type LoopbackCallbackResult, type LoopbackCallbackOptions } from './pkce.js'

const statePattern = /^[A-Za-z0-9_-]{1,256}$/
const invalid = () => new PkceLoopbackError('ENT_AUTH_CALLBACK_INVALID', 'Invalid authorization redirect')

function parseRedirect(uri: string, redirectUri: string, expectedState: string): LoopbackCallbackResult {
  if (typeof uri !== 'string' || uri.length > 4096 || !uri.startsWith(redirectUri + '?') || /[\s#]/.test(uri)) throw invalid()
  const fields = new Map<string, string>()
  for (const pair of uri.slice(redirectUri.length + 1).split('&')) {
    const separator = pair.indexOf('=')
    if (separator < 1) throw invalid()
    let key, value
    try {
      key = decodeURIComponent(pair.slice(0, separator).replaceAll('+', ' '))
      value = decodeURIComponent(pair.slice(separator + 1).replaceAll('+', ' '))
    } catch { throw invalid() }
    if (!['code', 'state', 'error'].includes(key) || fields.has(key)) throw invalid()
    fields.set(key, value)
  }
  const state = fields.get('state')
  if (fields.size !== 2 || !state || !statePattern.test(state)) throw invalid()
  const code = fields.get('code')
  if (code === undefined ? fields.get('error') !== 'access_denied' : !/^[A-Za-z0-9_-]{1,2048}$/.test(code)) throw invalid()
  if (state !== expectedState) throw new PkceLoopbackError('ENT_AUTH_STATE_INVALID', 'PKCE callback state mismatch')
  if (code === undefined) throw new PkceLoopbackError('ENT_AUTH_CANCELLED', 'PKCE login was declined')
  return { code, state }
}

/** 先等系统回调注册成功，再把授权页交给浏览器，避免浏览器立即跳转时丢失回调。 */
export async function startHostRedirect(host: HostRedirect, options: LoopbackCallbackOptions): Promise<LoopbackCallback> {
  const { expectedState, timeoutMs } = options
  const redirectUri = host.uri
  if (redirectUri !== 'com.owndsh.mobile://oauth/callback' || !statePattern.test(expectedState)) throw invalid()
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 300_000) throw invalid()
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
  let ready!: () => void
  let failed!: (error: unknown) => void
  const registered = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject })
  const result = (async () => {
    try {
      signal.throwIfAborted()
      const uri = await host.receive({ state: expectedState, timeoutMs, signal, ready })
      signal.throwIfAborted()
      return parseRedirect(uri, redirectUri, expectedState)
    } catch (error) {
      if (signal.aborted) throw new PkceLoopbackError('ENT_AUTH_CANCELLED', 'PKCE login was cancelled')
      if (error instanceof PkceLoopbackError) throw error
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new PkceLoopbackError('ENT_AUTH_TIMEOUT', 'PKCE callback timed out')
      }
      throw invalid()
    }
  })()
  void result.then(() => failed(invalid()), failed)
  await registered
  return { redirectUri, result, cancel }
}
