import type { AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PkceLoopbackError } from '../src/pkce.js'
import { authorizePlatform } from '../src/platform-authorization.js'
import { PLATFORM_GRANT_KEY } from '../src/platform-credentials.js'
import { provideAuthorization } from './memory-credentials.js'

let ctx: Context
beforeEach(() => {
  ctx = new Context()
  provideAuthorization(ctx)
})
afterEach(async () => { await ctx.fiber.dispose() })

it('only allows the owner of the current enterprise attempt to run browser login', async () => {
  const begin = () => ctx.authorization.begin({
    key: PLATFORM_GRANT_KEY,
    interaction: { notify: vi.fn(), prompt: vi.fn() },
  })
  await expect(begin()).rejects.toMatchObject({ code: 'NO_FLOW' })
  const login = vi.fn(async ({ signal }: AuthorizationSession) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
  })
  const task = authorizePlatform(ctx.authorization, login)
  await expect(begin()).rejects.toMatchObject({ code: 'ALREADY_IN_FLIGHT' })
  ctx.authorization.cancel(PLATFORM_GRANT_KEY)
  await expect(task).rejects.toMatchObject({ code: 'ENT_AUTH_CANCELLED' })
  await expect(begin()).rejects.toMatchObject({ code: 'NO_FLOW' })
  expect(login).toHaveBeenCalledTimes(1)
})

it('does not accept a credential left by an earlier attempt without a new record update', async () => {
  await ctx.credentials.modifyRecord(PLATFORM_GRANT_KEY, async () => ({ kind: 'grant', payload: {} }))
  await expect(authorizePlatform(ctx.authorization, async () => {})).rejects.toMatchObject({ code: 'NOT_COMMITTED' })
  expect(ctx.authorization.list()).toEqual([])
})

it('reports a declined browser callback to Authorization as cancelled', async () => {
  const settled = vi.fn()
  ctx.on('authorization/settled', settled)
  await expect(authorizePlatform(ctx.authorization, async () => {
    throw new PkceLoopbackError('ENT_AUTH_CANCELLED', 'declined')
  })).rejects.toMatchObject({ code: 'ENT_AUTH_CANCELLED' })
  expect(settled).toHaveBeenCalledWith(PLATFORM_GRANT_KEY, 'cancelled')
  expect(ctx.authorization.list()).toEqual([])
})
