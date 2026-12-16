import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { HostRedirect } from '../src/host.js'
import { startHostRedirect } from '../src/host-redirect.js'
import { browserLoginRequest } from '../src/platform-authorization.js'

const uri = 'com.owndsh.mobile://oauth/callback'
const state = 'expected_state'
const options = { expectedState: state, timeoutMs: 3000 }
const valid = uri + '?code=ok&state=' + state
function listener(value: string): HostRedirect {
  return { uri, async receive({ ready }) { ready(); return value } }
}

describe('host redirect', () => {
  it('subscribes before handing off and keeps the verifier in the platform client', async () => {
    const events: string[] = []
    let deliver!: (value: string) => void
    const redirect: HostRedirect = {
      uri,
      receive: request => new Promise(resolve => {
        deliver = resolve
        expect(request.state).toBe(state)
        queueMicrotask(() => { events.push('ready'); request.ready() })
      }),
    }
    let challenge: string | null = null
    const token = await browserLoginRequest({
      baseUrl: new URL('https://example.org'), installationId: 'id', state,
      signal: new AbortController().signal, timeoutMs: 3000, redirect,
      async openBrowser(url) {
        events.push('open')
        const params = new URL(url).searchParams
        expect(params.get('redirect_uri')).toBe(uri)
        expect(params.get('code_verifier')).toBeNull()
        challenge = params.get('code_challenge')
        deliver(valid)
      },
    })
    expect(events).toEqual(['ready', 'open'])
    expect(token).toMatchObject({ code: 'ok', redirectUri: uri, installationId: 'id' })
    if (token.grantType !== 'authorization_code') throw Error('wrong grant')
    expect(createHash('sha256').update(token.codeVerifier).digest('base64url')).toBe(challenge)
  })

  it('rejects malformed, duplicate, foreign or stale redirects', async () => {
    const invalid = [
      valid + '&code=again', valid + '&%63ode=again', valid + '&iss=issuer', valid + '#fragment',
      uri + '?state=' + state, uri + '?code=&state=' + state, uri + '?code=%FF&state=' + state, valid + '&',
      uri + '?error=unknown&state=' + state, valid + '&error=access_denied',
      uri + '?code=ok&state=' + 'a'.repeat(257), uri + '?code=' + 'a'.repeat(2049) + '&state=' + state,
      valid + 'a'.repeat(4096), valid.replace('oauth', 'user@oauth'), valid.replace('oauth', 'oauth:80'),
      valid.replace('callback', 'other'),
    ]
    for (const candidate of invalid) {
      const callback = await startHostRedirect(listener(candidate), options)
      await expect(callback.result).rejects.toMatchObject({ code: 'ENT_AUTH_CALLBACK_INVALID' })
    }
    const wrong = await startHostRedirect(listener(valid.replace(state, 'other')), options)
    await expect(wrong.result).rejects.toMatchObject({ code: 'ENT_AUTH_STATE_INVALID' })
    const denied = await startHostRedirect(listener(valid.replace('code=ok', 'error=access_denied')), options)
    await expect(denied.result).rejects.toMatchObject({ code: 'ENT_AUTH_CANCELLED' })
  })

  it('fails closed before browser handoff and propagates cancellation', async () => {
    const receive = vi.fn()
    await expect(startHostRedirect({ uri: 'https://example.com', receive }, options)).rejects.toMatchObject({ code: 'ENT_AUTH_CALLBACK_INVALID' })
    await expect(startHostRedirect({ uri, receive }, { ...options, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'ENT_AUTH_CANCELLED' })
    expect(receive).not.toHaveBeenCalled()
    await expect(startHostRedirect({ uri, async receive() { throw new DOMException('timeout', 'TimeoutError') } }, options))
      .rejects.toMatchObject({ code: 'ENT_AUTH_TIMEOUT' })
    const cb = await startHostRedirect({ uri, receive({ signal, ready }) {
      return new Promise(resolve => { signal.addEventListener('abort', () => resolve(valid)); ready() })
    } }, options)
    cb.cancel()
    await expect(cb.result).rejects.toMatchObject({ code: 'ENT_AUTH_CANCELLED' })
  })
})
