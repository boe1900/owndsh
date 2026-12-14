import { Context } from '@deepseek-ai/cordis'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import { ConnectionAuthentication, HostConnectionService, type ConnectionTrustRequest } from '@deepseek-ai/dsh-client-connection'
import { pluginEntryId } from '@deepseek-ai/dsh-host-plugin-inventory'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { expect, it, vi } from 'vitest'
import { openDshCarrier } from '../src/remote/dsh-carrier.js'

vi.mock(import('../src/remote/ego-policy.js'), async importOriginal => {
  const { createEgoPolicy } = await importOriginal()
  return { createEgoPolicy: (ctx, localFetch) => createEgoPolicy(ctx, localFetch, () => '0.9.14') }
})

it('admits the exact Ego request through the native WebServer for the duration of that request only', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(owner => { new ConnectionAuthentication(owner); new HostConnectionService(owner, []) })
    ctx.provide('typert', {})
    ctx.provide('remoteAccess', {})
    const connection = ctx.connection
    const path = '/api/ego/spaces'
    const alias = '/api/remoteClient/ego/spaces'
    let request: ConnectionTrustRequest | undefined
    const refusals: number[] = []
    ctx.webServer.register({
      kind: 'exact', path,
      handler(req, res, peer) {
        const original = { headers: req.headers, method: req.method, url: new URL(path, 'http://x').href }
        request = original
        for (const change of [
          { method: 'POST' }, { url: original.url + '?page=1' }, { url: original.url + '/' },
          { url: original.url + '#' }, { url: 'http://other' + path }, { headers: {} },
        ]) {
          const admission = connection.authentication.authenticate({ ...original, ...change })
          if ('rejection' in admission) refusals.push(admission.rejection)
        }
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ owner: peer?.principal.kind, browser: peer === connection.browserPeer }))
      },
    })
    const carrier = await openDshCarrier({
      connection, webServer: ctx.webServer, typertGateway: new TypertGateway(ctx, {}),
      workspaceRegistry: { list: () => [] },
      pluginInventory: { list: async () => ({ entries: [{ entryId: pluginEntryId('ego'), moduleName: 'dsh-ego-browser', enabled: true, fiberPhase: 'active' }] }) },
      pluginManager: { listBundles: async () => [{
        name: 'dsh-ego-browser', official: false, availability: 'profile', version: '0.9.14', enabled: true,
        installed: true, optional: false, removable: true, rows: [], overrides: [],
      }] },
    }, new AbortController().signal)
    try {
      const response = await carrier.fetch(alias, { method: 'GET', headers: {} })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ owner: 'owner', browser: false })
      expect(refusals).toEqual([401, 401, 401, 401, 401, 401])
      expect(connection.authentication.authenticate(request!)).toEqual({ rejection: 401 })
      await expect(carrier.fetch(alias + '?page=1', { method: 'GET', headers: {} })).rejects.toThrow('ENT_REMOTE_DENIED')
      await expect(carrier.fetch(alias, { method: 'POST', headers: {} })).rejects.toThrow('ENT_REMOTE_DENIED')
    } finally { await carrier.close() }
  } finally { await ctx.fiber.dispose() }
})
