import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import type { PiAiProviderRegistration, PiAiProviders } from '@deepseek-ai/dsh-llm-pi-ai'
import type { BootstrapSnapshot, EnterprisePlatformStatus } from '@owndsh/platform-client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerEnterpriseGateway, type EnterprisePlatformPort } from '../src/registration.js'

const requirePeer = createRequire(import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai'))
const { default: LlmRuntime, LlmAdapter } = requirePeer('@deepseek-ai/dsh-llm')
const responses = 'enterprise-openai-responses'
const chat = 'enterprise-openai-completions'
const first = { alias: 'first', apiProtocol: 'openai-responses', isDefault: true } as const
const second = { alias: 'second', apiProtocol: 'openai-completions', isDefault: false } as const

function snapshot(...models: BootstrapSnapshot['models']): BootstrapSnapshot {
  return {
    revision: 1,
    user: { id: '1', username: 'u', displayName: 'U', departmentId: null },
    device: { id: '2', installationId: '123e4567-e89b-42d3-a456-426614174010', status: 'ACTIVE' },
    models, quotas: [],
    plugins: { revision: 1, assignments: [] },
    skills: { revision: 1, skills: [] },
    sessionPolicy: { enabled: false, retentionDays: 90, maxBatchBytes: 1_048_576 },
  }
}

let ctx: Context
let current: BootstrapSnapshot | undefined
const listeners = new Set<(status: EnterprisePlatformStatus) => void>()
const platform: EnterprisePlatformPort = {
  bootstrap: () => structuredClone(current),
  subscribe(listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  request: async () => { throw new Error('unexpected platform request') },
}
function publish(next?: BootstrapSnapshot) {
  current = next
  for (const listener of listeners) listener({
    state: next ? 'READY' : 'SIGNED_OUT', bundleVersion: 'test', platformUrl: null, transport: 'webServer.register',
  })
}
const start = () => registerEnterpriseGateway(ctx, { platform, harnessVersion: 'test', bundleVersion: 'test' })
const routes = () => ctx.llm.listProviders().map(provider => provider.id).sort()

beforeEach(async () => {
  current = undefined
  ctx = new Context()
  await ctx.plugin(LlmRuntime)
})

afterEach(async () => {
  await ctx.fiber.dispose()
  vi.restoreAllMocks()
  expect(listeners.size).toBe(0)
})

it('exposes only managed routes and replaces profiles across login, refresh and logout', async () => {
  const dispose = await start()
  expect(routes()).toEqual([])
  expect(ctx.get('piAiProviders')).toBeUndefined()
  publish(snapshot(first, second))
  expect(routes()).toEqual(['enterprise', chat, responses])
  expect(await ctx.llm.listModels(responses)).toMatchObject([{ id: 'first' }])
  expect(await ctx.llm.listModels('enterprise')).toMatchObject([{ id: 'enterprise/default' }])
  const modelsUpdated = vi.fn()
  ctx.on('llm/models-updated', modelsUpdated)
  const updated = vi.fn()
  ctx.on('llm/adapters-updated', updated)
  publish(snapshot(first, second))
  expect(updated).not.toHaveBeenCalled()
  publish(snapshot({ ...first, alias: 'changed' }, second))
  expect(await ctx.llm.listModels(responses)).toMatchObject([{ id: 'changed' }])
  expect(updated).not.toHaveBeenCalled()
  expect(modelsUpdated).toHaveBeenCalledWith(responses)
  expect(modelsUpdated).not.toHaveBeenCalledWith(chat)
  publish(snapshot(second))
  expect(routes()).toEqual([chat])
  publish()
  expect(routes()).toEqual([])
  publish(snapshot(first))
  expect(routes()).toEqual(['enterprise', responses])
  await dispose()
  await dispose()
  expect(listeners.size).toBe(0)
  expect(routes()).toEqual([])
  publish(snapshot(first))
  expect(routes()).toEqual([])
})

it('keeps working routes and retries a rejected route on an identical refresh', async () => {
  current = snapshot(first)
  await start()
  const conflict = ctx.llm.registerAdapter([chat], new LlmAdapter())
  publish(snapshot(first, second))
  expect(await ctx.llm.listModels(responses)).toMatchObject([{ id: 'first' }])
  conflict()
  expect(routes()).toEqual(['enterprise', responses])
  publish(snapshot(first, second))
  expect(await ctx.llm.listModels(chat)).toMatchObject([{ id: 'second' }])
})

it('keeps a committed catalog refresh when a model-update listener fails', async () => {
  current = snapshot(first)
  await start()
  ctx.on('llm/models-updated', () => { throw new Error('listener failure') })
  publish(snapshot({ ...first, alias: 'changed' }))
  expect(await ctx.llm.listModels(responses)).toMatchObject([{ id: 'changed' }])
})

it('rolls back earlier registrations when startup fails and allows a clean restart', async () => {
  current = snapshot(first, second)
  const conflict = ctx.llm.registerAdapter([responses], new LlmAdapter())
  await expect(start()).rejects.toThrow(/already registered/)
  expect(routes()).toEqual([responses])
  expect(listeners.size).toBe(0)
  conflict()
  await start()
  expect(routes()).toEqual(['enterprise', chat, responses])
})

it('skips unchanged profiles and retries a rejected replacement without losing the current model', async () => {
  const registrations = new Map<string, PiAiProviderRegistration>()
  ctx.on('internal/service', (name, service: PiAiProviders) => {
    if (name !== 'piAiProviders' || !service) return
    const register = service.register
    vi.spyOn(service, 'register').mockImplementation(function (this: PiAiProviders, provider, profile) {
      const handle = register.call(this, provider, profile)
      registrations.set(provider, handle)
      return handle
    })
  }, { global: true })
  current = snapshot(second)
  await start()
  const replace = vi.spyOn(registrations.get(chat)!, 'replace')
  publish(snapshot(second))
  expect(replace).not.toHaveBeenCalled()
  replace.mockImplementationOnce(() => { throw new Error('temporary failure') })
  const changed = snapshot({ ...second, alias: 'new' })
  publish(changed)
  expect(await ctx.llm.listModels(chat)).toMatchObject([{ id: 'second' }])
  publish(changed)
  expect(await ctx.llm.listModels(chat)).toMatchObject([{ id: 'new' }])
})
