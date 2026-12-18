import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  apply,
  EnterpriseAccessGate,
  EnterpriseAccountLauncher,
  EnterpriseSettingsSection,
} from '../src/client.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({ Button: vi.fn(), Modal: vi.fn(), Menu: vi.fn() }))
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('enterprise Client plugin', () => {
  it('registers OwnDsh settings, access and account launcher slots, sharing the store', () => {
    const registrations: { options: Record<string, unknown>; component: unknown }[] = []
    const register = vi.fn((options, component) => {
      registrations.push({ options, component })
      return () => undefined
    })
    const inject = vi.fn((_name, callback: () => unknown) => callback())
    const slots = { inject, register }
    const remoteEvents: string[] = []
    apply({
      slots,
      remote: { $on: (event) => { remoteEvents.push(event); return () => undefined } },
      on: vi.fn(() => () => undefined),
      effect: effect => { effect() },
    })
    expect(remoteEvents).toContain('llm/adapters-updated')
    expect(remoteEvents).toContain('llm/models-updated')

    expect(inject.mock.calls.map(call => call[0])).toEqual(['settings.section', 'shell.overlay', 'settings.launcher'])
    expect(registrations.map(item => item.options)).toMatchObject([
      { name: 'settings.section', id: 'enterprise', order: 25, label: 'OwnDsh 设置' },
      { name: 'shell.overlay', id: 'enterprise-access', order: -100 },
      { name: 'settings.launcher', priority: -100 },
    ])
    expect(registrations.map(item => item.component)).toEqual([
      EnterpriseSettingsSection,
      EnterpriseAccessGate,
      EnterpriseAccountLauncher,
    ])
    const stores = registrations.map(item => (item.options['inject'] as () => { store: unknown })().store)
    expect(stores[0]).toBe(stores[1])
    expect(stores[0]).toBe(stores[2])
  })

  it('coalesces model events without refreshing the skill catalog', async () => {
    vi.useFakeTimers()
    const registrations: { options: Record<string, unknown>; component: unknown }[] = []
    const register = vi.fn((options, component) => {
      registrations.push({ options, component })
      return () => undefined
    })
    const inject = vi.fn((_name, callback: () => unknown) => callback())
    const listeners = new Map<string, () => void>()
    apply({
      slots: { inject, register },
      remote: {
        $on: (event, listener) => {
          listeners.set(event, listener)
          return () => listeners.delete(event)
        },
      },
      on: vi.fn(() => () => undefined),
      effect: effect => { effect() },
    })
    const settings = registrations.find(item => item.options.name === 'settings.section')!
    const stores = (settings.options.inject as () => { store: { refresh: () => Promise<void> }; skillStore: { reset: () => void } })()
    const refresh = vi.spyOn(stores.store, 'refresh').mockResolvedValue()
    const resetSkills = vi.spyOn(stores.skillStore, 'reset')

    listeners.get('llm/models-updated')!()
    listeners.get('llm/models-updated')!()
    await vi.runAllTimersAsync()

    expect(refresh).toHaveBeenCalledTimes(1)
    expect(resetSkills).not.toHaveBeenCalled()
  })

  it('cancels a queued refresh when the client effect is disposed', async () => {
    vi.useFakeTimers()
    const registrations: { options: Record<string, unknown>; component: unknown }[] = []
    const register = vi.fn((options, component) => {
      registrations.push({ options, component })
      return () => undefined
    })
    const inject = vi.fn((_name, callback: () => unknown) => callback())
    const listeners = new Map<string, () => void>()
    let disposeEffect: (() => void) | undefined
    apply({
      slots: { inject, register },
      remote: {
        $on: (event, listener) => {
          listeners.set(event, listener)
          return () => listeners.delete(event)
        },
      },
      on: vi.fn(() => () => undefined),
      effect: effect => { disposeEffect = effect() },
    })
    const settings = registrations.find(item => item.options.name === 'settings.section')!
    const stores = (settings.options.inject as () => { store: { refresh: () => Promise<void> } })()
    const refresh = vi.spyOn(stores.store, 'refresh').mockResolvedValue()

    listeners.get('llm/models-updated')!()
    disposeEffect!()
    await vi.runAllTimersAsync()

    expect(refresh).not.toHaveBeenCalled()
    expect(listeners.has('llm/models-updated')).toBe(false)
  })

  it('only registers remote banner and barrier for a validated fixed view', () => {
    const viewId = 'abcdefghijklmnop'
    vi.stubGlobal('window', {
      location: { pathname: `/enterprise/remote/views/${viewId}/`, assign: vi.fn() },
      __OWNDSH_REMOTE_VIEW__: {
        viewId, deviceId: '11', name: 'Remote B', authority: 'tenant/user/b/v1', localUrl: '/',
        stateUrl: `/enterprise/api/v1/local/remote/views/${viewId}/state`,
        reconnectUrl: `/enterprise/api/v1/local/remote/views/${viewId}/reconnect`,
      },
    })
    const register = vi.fn()
    const remoteSubscribe = vi.fn()
    const configGet = vi.fn()
    const effect = vi.fn()
    apply({ slots: { inject: (_name, callback) => callback(), register }, remote: { $on: remoteSubscribe }, configForms: { get: configGet }, effect })
    expect(register.mock.calls.map(call => call[0].name)).toEqual(['shell.bottom', 'shell.overlay'])
    expect(remoteSubscribe).not.toHaveBeenCalled()
    expect(configGet).not.toHaveBeenCalled()
    expect(effect).not.toHaveBeenCalled()
    expect(register.mock.calls[0]?.[0].inject().store).toBe(register.mock.calls[1]?.[0].inject().store)
  })

  it('blocks a remote mount without metadata instead of registering a local page', () => {
    vi.stubGlobal('window', { location: { pathname: '/enterprise/remote/views/abcdefghijklmnop/' } })
    const register = vi.fn()
    apply({ slots: { inject: (_name, callback) => callback(), register } })
    expect(register.mock.calls).toHaveLength(1)
    expect(register.mock.calls[0]?.[0]).toMatchObject({ name: 'shell.overlay', id: 'enterprise-remote-invalid' })
  })
})
