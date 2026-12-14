import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import type { EnterprisePlatformService, EnterprisePlatformStatus } from '@owndsh/platform-client'
import { afterEach, expect, it, vi } from 'vitest'
import { mountEnterpriseMarket } from '../src/market.js'

const community = 'https://community.example/enterprise/plugin-market/index.json'
const stale = 'http://127.0.0.1:43122/enterprise/plugin-market/index.json'
const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

async function fixture(initial: EnterprisePlatformStatus['state'], firstWrite?: Promise<void>, sources = [community, stale], patch?: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(owner => { new ConnectionAuthentication(owner); new HostConnectionService(owner, []) })
  let urls = sources
  let state = initial
  let notify: () => void = () => {}
  const request = vi.fn(async () => Response.json({ format: 1, plugins: [] }))
  const platform = {
    status: () => ({ state }),
    subscribe(callback: () => void) { notify = callback; return () => { notify = () => {} } },
    request,
  } as unknown as EnterprisePlatformService
  const setIndexes = vi.fn(async (next: string[]) => {
    const wait = firstWrite
    firstWrite = undefined
    await wait
    urls = next
  })
  const market = mountEnterpriseMarket(ctx.webServer, platform, {
    listIndexes: () => urls.map(url => ({ url })), setIndexes,
  }, { warn: vi.fn() }, patch)
  ctx.effect(() => market.dispose)
  return { request, setIndexes, refresh: market.refresh, urls: () => urls,
    transition(next: typeof initial) { state = next; notify() } }
}

it('admits the native market fetch only on its active local route, preserving other sources', async () => {
  const env = await fixture('READY')
  const url = env.urls()[1]!
  expect(env.urls()[0]).toBe(community)
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/enterprise\/plugin-market\/[a-f0-9-]+\/index\.json$/)
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ format: 1, plugins: [] })
  expect(env.request).toHaveBeenCalledWith('/enterprise/plugin-market/index.json', expect.objectContaining({
    headers: { accept: 'application/json' },
  }))
  for (const response of [
    await fetch(url, { method: 'POST' }), await fetch(url + '?extra=true'),
    await fetch(url, { headers: { origin: new URL(url).origin } }),
    await fetch(url, { headers: { cookie: 'test=fixture' } }),
  ]) {
    expect(response.ok).toBe(false)
    await response.body?.cancel()
  }
  expect(env.request).toHaveBeenCalledOnce()
  env.transition('REFRESHING')
  env.refresh()
  expect(env.setIndexes).toHaveBeenCalledOnce()
  env.transition('SIGNED_OUT')
  await vi.waitFor(() => expect(env.urls()).toEqual([community]))
  expect((await fetch(url)).ok).toBe(false)
  env.transition('READY')
  await vi.waitFor(() => expect(env.urls()).toHaveLength(2))
  expect(env.urls()[1]).not.toEqual(url)
})

it('leaves custom indexes that share the old pathname intact', async () => {
  const custom = [stale + '?tenant=example', stale.replace('http:', 'https:')]
  const env = await fixture('SIGNED_OUT', undefined, [...custom, stale])
  expect(env.urls()).toEqual(custom)
})

it('imports legacy custom sources only when the official market has no settings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'owndsh-market-'))
  try {
    const patch = join(dir, 'cordis.patch.yml')
    const legacy = { id: 'owndsh-plugin-market', name: '@deepseek-ai/dsh-plugin-market', config: { indexes: [stale, community] } }
    await writeFile(patch, JSON.stringify([legacy]))
    const env = await fixture('SIGNED_OUT', undefined, [], patch)
    expect(env.urls()).toEqual([community])
    const own = await fixture('SIGNED_OUT', undefined, ['https://other.example/market'], patch)
    expect(own.urls()).toEqual(['https://other.example/market'])
    await writeFile(patch, JSON.stringify([legacy, { id: 'plugin-market', config: { indexes: [] } }]))
    const cleared = await fixture('SIGNED_OUT', undefined, [], patch)
    expect(cleared.urls()).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('applies a queued login even if the preceding settings write fails', async () => {
  const delay = Promise.withResolvers<void>()
  const env = await fixture('SIGNED_OUT', delay.promise)
  env.transition('READY')
  delay.reject(new Error('interrupted stale index removal'))
  await vi.waitFor(() => expect(env.setIndexes).toHaveBeenCalledTimes(2))
  expect(env.urls()[0]).toEqual(community)
  expect(env.urls()[1]).not.toEqual(stale)
})

it('preserves legacy sources when login retries an interrupted migration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'owndsh-market-retry-'))
  try {
    const patch = join(dir, 'cordis.patch.yml')
    await writeFile(patch, JSON.stringify([{ id: 'owndsh-plugin-market', config: { indexes: [stale, community] } }]))
    const delay = Promise.withResolvers<void>()
    const env = await fixture('SIGNED_OUT', delay.promise, [], patch)
    env.transition('READY')
    delay.reject(new Error('settings write interrupted'))
    await vi.waitFor(() => expect(env.setIndexes).toHaveBeenCalledTimes(2))
    expect(env.urls()[0]).toEqual(community)
    expect(env.urls()).toHaveLength(2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
