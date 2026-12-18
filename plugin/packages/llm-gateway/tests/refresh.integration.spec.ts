import { createServer, type AddressInfo, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { Context } from '@deepseek-ai/cordis'
import type { BootstrapSnapshot, EnterpriseLocalPlatformPort, EnterprisePlatformStatus, WebServerRoutePort } from '@owndsh/platform-client'
import { registerEnterpriseLocalApi } from '@owndsh/platform-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerEnterpriseGateway, type EnterprisePlatformPort } from '../src/registration.js'

const requirePeer = createRequire(import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai'))
const { default: LlmRuntime } = requirePeer('@deepseek-ai/dsh-llm')
const responses = 'enterprise-openai-completions'

function snapshot(revision: number, alias: string): BootstrapSnapshot {
  return {
    revision,
    user: { id: '1', username: 'u', displayName: 'U', departmentId: null },
    device: { id: '2', installationId: '123e4567-e89b-42d3-a456-426614174010', status: 'ACTIVE' },
    models: [{ alias, name: alias, apiProtocol: 'openai-completions', isDefault: true }],
    quotas: [],
    plugins: { revision: 1, assignments: [] },
    skills: { revision: 1, skills: [] },
    sessionPolicy: { enabled: false, retentionDays: 90, maxBatchBytes: 1_048_576 },
  }
}

function status(snapshotValue: BootstrapSnapshot | undefined): EnterprisePlatformStatus {
  return snapshotValue === undefined
    ? { state: 'SIGNED_OUT', bundleVersion: 'test', platformUrl: 'https://enterprise.example.com', transport: 'webServer.register' }
    : {
        state: 'READY', bundleVersion: 'test', platformUrl: 'https://enterprise.example.com', transport: 'webServer.register',
        revision: snapshotValue.revision, user: snapshotValue.user,
      }
}

describe('enterprise refresh integration', () => {
  let ctx: Context
  let server: Server | undefined

  beforeEach(async () => {
    ctx = new Context()
    await ctx.plugin(LlmRuntime)
  })

  afterEach(async () => {
    server?.closeAllConnections()
    if (server !== undefined) await new Promise<void>(resolve => server!.close(() => resolve()))
    await ctx.fiber.dispose()
  })

  it('refreshes the live model catalog through the local refresh endpoint', async () => {
    let current = snapshot(1, 'first')
    const listeners = new Set<(value: EnterprisePlatformStatus) => void>()
    const refresh = vi.fn(async () => {
      current = snapshot(2, 'second')
      const nextStatus = status(current)
      for (const listener of listeners) listener(nextStatus)
      return nextStatus
    })
    const platform = {
      bootstrap: () => structuredClone(current),
      subscribe(listener: (value: EnterprisePlatformStatus) => void) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      request: async () => { throw new Error('unexpected platform request') },
      status: () => status(current),
      refresh,
      setServerUrl: async (serverUrl: string) => ({ serverUrl }),
      startLogin: async () => ({ flowId: 'flow-1' }),
      cancelLogin: () => true,
      logout: async () => undefined,
    } as EnterprisePlatformPort & EnterpriseLocalPlatformPort

    const routes = new Map<string, Parameters<WebServerRoutePort['register']>[0]>()
    let port = 0
    const webServer: WebServerRoutePort = {
      host: '127.0.0.1',
      get port() { return port },
      register(route) {
        const key = `${route.kind}:${route.path}`
        if (routes.has(key)) throw new Error(`duplicate route ${key}`)
        routes.set(key, route)
        return () => { routes.delete(key) }
      },
    }
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
      const route = routes.get(`exact:${path}`)
      if (route === undefined) return void response.writeHead(404).end()
      void Promise.resolve(route.handler(request, response))
    })
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port

    const disposeLocalApi = registerEnterpriseLocalApi(webServer, { platform })
    const disposeGateway = await registerEnterpriseGateway(ctx, { platform, harnessVersion: 'test', bundleVersion: 'test' })
    const modelsUpdated = vi.fn()
    ctx.on('llm/models-updated', modelsUpdated)

    try {
      expect(await ctx.llm.listModels(responses)).toMatchObject([{ id: 'first' }])
      const response = await fetch(`http://127.0.0.1:${port}/enterprise/api/v1/local/refresh`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({ data: { state: 'READY', revision: 2 } })
      expect(refresh).toHaveBeenCalledOnce()
      expect(await ctx.llm.listModels(responses)).toMatchObject([{ id: 'second' }])
      expect(modelsUpdated).toHaveBeenCalledTimes(2)
      expect(modelsUpdated).toHaveBeenCalledWith(responses)
      expect(modelsUpdated).toHaveBeenCalledWith('enterprise')
    } finally {
      disposeLocalApi()
      await disposeGateway()
    }
  })
})
