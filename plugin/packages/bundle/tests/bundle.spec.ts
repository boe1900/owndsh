import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import { describe, expect, it, vi } from 'vitest'
import {
  Config,
  inject,
} from '../src/index.js'
import * as BuiltModule from '../lib/index.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

describe('enterprise bundle', () => {
  it('declares the official bundle and Client module manifests', async () => {
    const manifest = JSON.parse(await readFile(resolve(ROOT, 'package.json'), 'utf8')) as Record<string, any>
    expect(manifest.dsh.bundle.patch).toBe('./cordis.patch.yml')
    expect(manifest.dsh.client).toMatchObject({ platform: 'web' })
    expect(manifest.dsh.client.inject).toEqual([
      '@deepseek-ai/dsh-api-remotes',
      '@deepseek-ai/dsh-client-ui-layout',
      '@deepseek-ai/dsh-client-ui-settings-general',
    ])
    expect(manifest.dependencies).toMatchObject({ ws: '8.21.3' })
    expect(manifest.peerDependencies['@deepseek-ai/dsh-llm']).toBe('0.3.0-rc.1')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-credentials']).toBe('0.3.0-rc.1')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-llm-pi-ai']).toBe('0.3.0-rc.1')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-session']).toBeUndefined()
    expect(manifest.peerDependencies['@deepseek-ai/dsh-subprocess']).toBe('0.3.0-rc.1')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-host-plugin-inventory']).toBe('0.3.0-rc.1')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-plugin-manager']).toBe('0.3.0-rc.1')
    expect(manifest.peerDependencies['@deepseek-ai/schemastery']).toBe('~3.20.0')
    expect(manifest.peerDependencies.yaml).toBe('^2.9.1')
    expect(inject).toEqual([
      'webServer', 'connection', 'connection.authentication', 'typertGateway', 'workspaceRegistry', 'credentials', 'authorization', 'settings', 'llm', 'pluginInventory', 'pluginManager',
    ])
    expect(BuiltModule.inject).toEqual(inject)
    expect(Config({
      baseUrl: 'https://enterprise.example.com',
    })).toMatchObject({
      requestTimeoutMs: 360_000,
      disposeTimeoutMs: 3_000,
    })
    const defaultConfig = Config({})
    expect((defaultConfig.baseUrl as unknown as { get(): string }).get()).toBe('')
    expect('get' in defaultConfig.remote && defaultConfig.remote.get()).toEqual({ enabled: false })
    const patch = await readFile(resolve(ROOT, 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain("name: 'owndsh-plugin'")
    expect(patch).toMatch(/^- id: agent-default-model\n  config:\n    provider: enterprise\n    model: enterprise\/default/m)
    expect(patch).not.toContain("- insert:\n    - id: agent-default-model")
    expect(patch).toMatch(/id: agent-default-model[\s\S]*provider: enterprise[\s\S]*model: enterprise\/default/)
    for (const id of ['llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'ui-settings-models']) {
      expect(patch).toMatch(new RegExp(`id: ${id}\\n  disabled: true`))
    }
    expect(patch).not.toContain('id: mcp-resources')
    expect(patch).not.toContain('id: ui-plugin-manager')
    expect(patch).not.toContain('deepseek-harness')
    expect(patch).not.toContain('plugin-market')
    expect(manifest.peerDependencies['@deepseek-ai/dsh-client-ui-plugin-market']).toBeUndefined()
    const source = await readFile(resolve(ROOT, 'src/index.ts'), 'utf8')
    expect(source).toContain('const HARNESS_VERSION = APP_IDENTITY.version')
    expect(source).toContain("createRequire(import.meta.url)('../package.json')")
    expect(source).not.toContain("const HARNESS_VERSION = '0.1.1-rc.2'")
  })

  it('imports the published Host module under Node ESM', async () => {
    expect(BuiltModule.apply).toBeTypeOf('function')
  })

  it('materializes the built lazy-CJS Client factory and registers OwnDsh settings, access and account launcher slots', async () => {
    const source = await readFile(resolve(ROOT, 'lib/client.js'), 'utf8')
    expect(source).toContain("id: 'owndsh-plugin'")
    expect(source).not.toContain('@deepseek-ai/dsh-typert-protocol')
    let factory: ((require: (id: string) => unknown) => Record<string, unknown>) | undefined
    runInNewContext(source, {
      AbortController,
      DOMException,
      fetch,
      window: {
        location: { pathname: '/', origin: 'http://127.0.0.1:52366' },
        __ModuleLoader__: {
          load(record: { factory: typeof factory }) { factory = record.factory },
        },
      },
    })
    const nodeRequire = createRequire(import.meta.url)
    const client = factory?.((id) => {
      if (id === 'react') return React
      if (id === 'react/jsx-runtime') return ReactJsxRuntime
      if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Modal: vi.fn(), Button: vi.fn(), Menu: vi.fn() }
      return nodeRequire(id)
    }) as { apply?: (ctx: unknown) => void } | undefined
    expect(client?.apply).toBeTypeOf('function')
    const register = vi.fn((_options: { name: string }) => () => undefined)
    const slots = { inject: (_name: string, callback: () => unknown) => callback(), register }
    client?.apply?.({ effect: (effect: () => unknown) => effect(), slots,
      configForms: { get: () => ({}) },
      remote: { $on: () => () => undefined }, on: () => () => undefined })
    expect(register.mock.calls.map(call => call[0].name)).toEqual(['settings.section', 'shell.overlay', 'settings.launcher'])
    expect(source).toContain("data-plugin-css=\"' + id + '\"")
  })

  it('contains no ambient Remote shim or sibling source import', async () => {
    const files = [
      resolve(ROOT, 'src/index.ts'),
      resolve(ROOT, 'lib/index.js'),
      resolve(ROOT, 'lib/client.js'),
    ]
    const combined = (await Promise.all(files.map(path => readFile(path, 'utf8')))).join('\n')
    expect(combined).not.toMatch(/declare module ['"]@deepseek-ai\/dsh-typert-protocol/)
    expect(combined).not.toContain('/deepseek-harness/')
    expect(combined).not.toContain('../deepseek-harness')
    expect(combined).toContain("from '@deepseek-ai/dsh-llm'")
    expect(combined).toMatch(/from ["']@deepseek-ai\/dsh-credentials["']/)
    expect(combined).toMatch(/from ["']@deepseek-ai\/dsh-llm-pi-ai["']/)
    expect(combined).not.toContain("from '@deepseek-ai/dsh-session'")
    expect(combined).toContain("from '@deepseek-ai/schemastery'")
    expect(combined).not.toContain('enterprisePluginDistribution')
    expect(combined).toContain('removeBundle("owndsh-plugin")')
    expect(combined).not.toContain('enterpriseSessionSync')
    expect(combined).not.toContain('ENT_PLUGIN_CORE_PROTECTED')
    expect(combined).toContain('require("@deepseek-ai/dsh-client-ui-primitives")')
    expect(combined).not.toContain('globalThis.confirm(')
  })
})
