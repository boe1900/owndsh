import { afterEach, describe, expect, it, vi } from 'vitest'
import { NOISE_PROLOGUE, NOISE_PROTOCOL_NAME, recoverRemoteLink, remoteLinkRetryable, type RemoteDshLink } from '../src/index.js'

function link(reason?: string, hostPublicKey = 'host'): RemoteDshLink {
  const lifetime = new AbortController()
  if (reason) lifetime.abort(new Error(reason))
  return {
    id: 'test', linkId: 'test', deviceId: '1', hostPublicKey, signal: lifetime.signal,
    async fetch() { throw new Error('unexpected replay') },
    async openMux() { throw new Error('unexpected replay') },
    close() { lifetime.abort() },
  }
}

describe('remote core', () => {
  afterEach(() => { vi.useRealTimers() })

  it('freezes the Noise parameters', () => {
    expect(NOISE_PROTOCOL_NAME).toBe('Noise_IK_25519_ChaChaPoly_SHA256')
    expect(NOISE_PROLOGUE).toBe('owndsh.remote.v1')
  })

  it('only retries positively identified network failures', () => {
    for (const reason of ['ENT_REMOTE_TAKEN_OVER', 'ENT_REMOTE_CLOSED', 'ENT_REMOTE_PROTOCOL', 'ENT_DEVICE_REVOKED', 'ENT_AUTH_REQUIRED']) {
      expect(remoteLinkRetryable(link(reason))).toBe(false)
    }
  })

  it('closes a late candidate with a different host key and stops retrying', async () => {
    vi.useFakeTimers()
    const next = link(undefined, 'other')
    const dial = vi.fn(async () => next)
    const result = recoverRemoteLink(link('ENT_REMOTE_NETWORK'), new AbortController().signal, dial)
    const check = expect(result).rejects.toThrow('CLOSED')
    await vi.runAllTimersAsync()
    await check
    expect(dial).toHaveBeenCalledTimes(1)
    expect(next.signal.aborted).toBe(true)
  })

  it('bounds retries and never attempts to take over another page', async () => {
    vi.useFakeTimers()
    for (const [code, count] of [['ENT_REMOTE_BUSY', 1], ['ENT_REMOTE_UNAVAILABLE', 6]] as const) {
      const dial = vi.fn(async () => { throw new Error(code) })
      const result = recoverRemoteLink(link('ENT_REMOTE_DIRECT_LOST'), new AbortController().signal, dial)
      const check = expect(result).rejects.toThrow(code)
      await vi.runAllTimersAsync()
      await check
      expect(dial).toHaveBeenCalledTimes(count)
    }
  })
})
