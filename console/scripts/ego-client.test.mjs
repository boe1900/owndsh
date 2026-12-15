import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import React from 'react'
import { render } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { patchEgoClient } from './ego-client.mjs'

test('the patched Ego browser panel renders without the local login bridge', async () => {
  const runtime = createRequire(resolve('native-runtime/package.json'))
  const source = patchEgoClient(await readFile(runtime.resolve('dsh-ego-browser/client')))
  const cleanups = []
  let component
  let plugin
  let view
  const loader = window.__ModuleLoader__
  const old = [], fresh = []
  vi.stubGlobal('__OWNDSH_EGO_TRANSPORT__', {
    available: true,
    fetch: vi.fn(async () => Response.json({ ok: true, spaces: [] })),
    EventSource: class extends EventTarget { constructor() { super(); old.push(this) } close = vi.fn() },
  })
  const ctx = {
    locale: { register: () => () => {} },
    effect: fn => { const cleanup = fn(); if (cleanup) cleanups.push(cleanup); return cleanup },
    get: name => name === 'betterSidebar' ? { registerTab: tab => { component = tab.component; return () => {} } } : undefined,
  }
  try {
    window.__ModuleLoader__ = { load: ({ factory }) => { plugin = factory(name => {
      if (name === 'react') return React
      if (name === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: state => ({ getSnapshot: () => state, subscribe: () => () => {}, update: fn => fn(state) }) }
      throw new Error('Unexpected client dependency: ' + name)
    }) } }
    new Function(source.toString('utf8'))()
    plugin.apply(ctx)
    expect(component).toBeTypeOf('function')
    view = render(React.createElement(component, { visible: false, ctx }))
    const html = view.container.innerHTML
    expect(html).toContain('dsh-ego-side-root')
    expect(html).not.toContain('dsh-ego-side-loginbtn')
    view.rerender(React.createElement(component, { visible: true, ctx }))
    await vi.waitFor(() => expect(old.length).toBeGreaterThan(0))
    const fetch = vi.fn(async () => Response.json({ ok: true, spaces: [] }))
    vi.stubGlobal('__OWNDSH_EGO_TRANSPORT__', {
      available: true, fetch,
      EventSource: class extends EventTarget { constructor() { super(); fresh.push(this) } close = vi.fn() },
    })
    window.dispatchEvent(new Event('owndsh-ego-resume'))
    await vi.waitFor(() => expect(fresh.length).toBeGreaterThan(0))
    expect(fetch).toHaveBeenCalledWith('/api/ego/watch/status', { cache: 'no-store' })
    expect(fetch.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
    expect(old.every(stream => stream.close.mock.calls.length)).toBe(true)
  } finally {
    view?.unmount()
    for (const cleanup of cleanups.reverse()) cleanup()
    window.__ModuleLoader__ = loader
    vi.unstubAllGlobals()
  }
})
