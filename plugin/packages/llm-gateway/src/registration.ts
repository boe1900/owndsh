import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import type {
  BootstrapSnapshot,
  EnterprisePlatformStatus,
} from '@owndsh/platform-client'
import { buildEnterpriseProfiles } from './profiles.js'
import {
  startEnterpriseProxy,
  type EnterpriseProxyHandle,
  type EnterpriseProxyPlatformPort,
} from './proxy.js'

export interface EnterprisePlatformPort extends EnterpriseProxyPlatformPort {
  bootstrap(): BootstrapSnapshot | undefined
  subscribe(listener: (status: EnterprisePlatformStatus) => void): () => void
}

export interface EnterpriseGatewayOptions {
  readonly platform: EnterprisePlatformPort
  readonly harnessVersion: string
  readonly bundleVersion: string
}

interface RegisteredRoute {
  profile: LlmPiAi.PiAiProviderProfile
  registration: LlmPiAi.PiAiProviderRegistration
}

function registerRoutes(ctx: Context, platform: EnterprisePlatformPort, proxy: EnterpriseProxyHandle): void {
  const routes = new Map<string, RegisteredRoute>()
  const refresh = (initial: boolean): void => {
    const profiles = buildEnterpriseProfiles(platform.bootstrap(), proxy.baseURL, proxy.authorization)
    for (const [provider, route] of routes) {
      if (profiles[provider]) continue
      route.registration()
      routes.delete(provider)
    }
    for (const [provider, profile] of Object.entries(profiles)) {
      const current = routes.get(provider)
      try {
        if (!current) {
          const registration = ctx.piAiProviders.register(provider, profile)
          routes.set(provider, { profile, registration })
        } else if (!isDeepStrictEqual(current.profile, profile)) {
          current.registration.replace(profile)
          current.profile = profile
          // dsh 0.3.0-rc.2 keeps the adapter route alive while allowing its
          // catalog to change.  The model picker listens for this event and
          // reloads listModels() without requiring a Harness restart.
          try {
            ctx.emit('llm/models-updated', provider)
          } catch (error) {
            ctx.logger.warn(`enterprise llm: model update notification failed for ${provider}`)
            ctx.logger.warn(error)
          }
        }
      } catch (error) {
        if (initial) throw error
        ctx.logger.error(`enterprise llm: failed to refresh provider ${provider}`)
        ctx.logger.error(error)
      }
    }
  }
  refresh(true)
  ctx.effect(() => platform.subscribe(() => refresh(false)))
}

/** 仅向企业专用 adapter 注册平台提供的路由，凭据和请求仍由本地代理处理。 */
export async function registerEnterpriseGateway(ctx: Context, options: EnterpriseGatewayOptions): Promise<() => Promise<void>> {
  return ctx.effect(async function* () {
    const proxy = await startEnterpriseProxy(options)
    yield proxy.dispose
    const isolated = ctx.isolate('settings').isolate('piAiProviders')
    const adapter = isolated.plugin(LlmPiAi, { providers: {} })
    yield adapter.dispose
    await adapter
    const providers = isolated.inject(['piAiProviders'], child => registerRoutes(child, options.platform, proxy))
    yield providers.dispose
    await providers
  })
}
