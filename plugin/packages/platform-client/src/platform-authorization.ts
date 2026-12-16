import type { AuthorizationService, AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import type { TokenRequest } from '@owndsh/contracts'
import { createPkceS256, PkceLoopbackError, startLoopbackCallback } from './pkce.js'
import type { HostRedirect } from './host.js'
import { startHostRedirect } from './host-redirect.js'
import { PLATFORM_GRANT_KEY } from './platform-credentials.js'

export async function authorizePlatform(
  authorization: AuthorizationService,
  login: (session: AuthorizationSession) => Promise<void>,
): Promise<void> {
  let running: Promise<void> | undefined
  const unregister = authorization.registerFlow({
    key: PLATFORM_GRANT_KEY,
    label: 'OwnDsh',
    methods: [{ id: 'pkce', label: '企业登录' }],
    run: async (session) => {
      if (running) throw new Error('enterprise login already started')
      running = login(session)
      try {
        await running
      } catch (error) {
        if (error instanceof PkceLoopbackError && error.code === 'ENT_AUTH_CANCELLED') {
          authorization.cancel(PLATFORM_GRANT_KEY)
        }
        throw error
      }
    },
  })
  try {
    const outcome = await authorization.begin({
      key: PLATFORM_GRANT_KEY,
      interaction: {
        notify: () => {},
        prompt: async () => { throw new Error('enterprise login requires a browser') },
      },
    })
    if (outcome.status === 'cancelled') {
      // begin 可以在回环监听器和请求响应取消之前返回。
      await running?.catch(() => {})
      throw new PkceLoopbackError('ENT_AUTH_CANCELLED', 'enterprise login cancelled')
    }
  } finally {
    unregister()
  }
}

export async function browserLoginRequest(options: {
  baseUrl: URL
  installationId: string
  state: string
  timeoutMs: number
  signal: AbortSignal
  redirect?: HostRedirect | undefined
  openBrowser: (url: string, signal: AbortSignal) => Promise<void>
}): Promise<TokenRequest> {
  const { baseUrl, installationId, state, timeoutMs, signal } = options
  const pkce = createPkceS256()
  const listener = { expectedState: state, timeoutMs, signal }
  const callback = options.redirect
    ? await startHostRedirect(options.redirect, listener)
    : await startLoopbackCallback({ ...listener, successRedirectUri: new URL('/authorized', baseUrl).toString() })
  try {
    signal.throwIfAborted()
    const authorizeUrl = new URL('/enterprise/auth/v1/authorize', baseUrl)
    authorizeUrl.search = new URLSearchParams({
      client_id: 'dsh-desktop',
      redirect_uri: callback.redirectUri,
      state,
      code_challenge: pkce.challenge,
      code_challenge_method: pkce.method,
      installation_id: installationId,
    }).toString()
    const [, result] = await Promise.all([options.openBrowser(authorizeUrl.toString(), signal), callback.result])
    signal.throwIfAborted()
    return {
      grantType: 'authorization_code',
      code: result.code,
      clientId: 'dsh-desktop',
      redirectUri: callback.redirectUri,
      codeVerifier: pkce.verifier,
      installationId,
    }
  } finally {
    callback.cancel()
  }
}
