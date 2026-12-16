import { createRequire } from 'node:module'
import { mountEnterpriseMarket } from './market.js'
import type { Context } from '@deepseek-ai/cordis'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { SettingsForms } from '@deepseek-ai/dsh-settings'
import type { PluginInventoryGateway } from '@deepseek-ai/dsh-host-plugin-inventory'
import type { PluginManager } from '@deepseek-ai/dsh-plugin-manager'
import type {} from '@deepseek-ai/dsh-plugin-market'
import { APP_IDENTITY, type LlmRuntime } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import { registerEnterpriseGateway } from '@owndsh/llm-gateway'
import {
  EnterprisePlatformService,
  OWNDSH_SETTINGS_ENTRY,
  type OwnDshHost,
  type WebServerRoutePort,
} from '@owndsh/platform-client'
import { mountEnterpriseSkillProvider } from './skill-provider.js'
import { createRemoteWorkspaceRuntime, type RemoteWorkspaceContext } from './remote/workspace-runtime.js'
import { RemoteViewRegistry } from './remote/view-registry.js'
import { mountRemoteLocalApi } from './remote/local-remote-api.js'
import { mountRemoteViewHttp, mountRemoteViewMux, type RemoteViewContext } from './remote/view-mount.js'

export const name = 'owndsh'
export const inject = ['webServer', 'connection', 'connection.authentication', 'typertGateway', 'workspaceRegistry', 'credentials', 'authorization', 'settings', 'llm', 'pluginInventory', 'pluginManager']

const HARNESS_VERSION = APP_IDENTITY.version
const { version: BUNDLE_VERSION } = createRequire(import.meta.url)('../package.json') as { version: string }

function volatile<T>(schema: z<T>): z<T> {
  return (schema as unknown as { extra(key: string, value: unknown): z<T> }).extra('volatile', true)
}

export interface Config {
  /** 可选安装默认值；用户可在欢迎页写入 Harness 官方 settings。 */
  readonly baseUrl?: string
  readonly remote: { readonly enabled: boolean }
  readonly requestTimeoutMs: number
  readonly disposeTimeoutMs: number
}

export const Config: z<Config> = z.object({
  baseUrl: volatile(z.string().default('')),
  remote: volatile(z.object({ enabled: z.boolean().default(false) }).default({ enabled: false })),
  requestTimeoutMs: z.number().step(1).min(1).default(360_000),
  disposeTimeoutMs: z.number().step(1).min(1).default(3_000),
})

type EnterpriseHostContext = Context & RemoteWorkspaceContext & RemoteViewContext & {
  readonly webServer: WebServerRoutePort
  readonly credentials: CredentialProvider
  readonly settings: SettingsForms
  readonly llm: LlmRuntime
  readonly pluginInventory: PluginInventoryGateway
  readonly pluginManager: PluginManager
}

interface DesktopActionsPort {
  requestRestart(): Promise<void>
}

/** 在 Harness 官方 Service 上挂载平台控制面并配置官方 dsh-llm-pi-ai。 */
type RuntimeConfig = Omit<Config, 'remote'> & {
  readonly remote: Config['remote'] | { get(): Config['remote'] }
}

export function apply(ctx: EnterpriseHostContext, config: RuntimeConfig): void {
  const invalidateSkills = mountEnterpriseSkillProvider(ctx)
  const host = ctx.get('owndshHost') as OwnDshHost | undefined
  const desktopActions = ctx.get('desktopActions') as DesktopActionsPort | undefined
  const platform = new EnterprisePlatformService(ctx, {
    ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
    harnessVersion: HARNESS_VERSION,
    bundleVersion: BUNDLE_VERSION,
    requestTimeoutMs: config.requestTimeoutMs,
    disposeTimeoutMs: config.disposeTimeoutMs,
  }, {
    ...(host && { openBrowser: host.openBrowser, installation: { publishExclusive: host.publishExclusive } }),
    ...(host?.redirect && { redirect: host.redirect }),
    uninstallPlugin: async () => {
      const result = await ctx.pluginManager.removeBundle('owndsh-plugin')
      if (result.application === 'failed') throw new Error(result.error?.diagnostic ?? 'OwnDsh uninstall failed')
      return desktopActions === undefined || result.application !== 'restart-required' ? {} : {
        restart: () => {
          void desktopActions.requestRestart().catch(() => {
            ctx.logger.error('owndsh: desktop restart request failed after uninstall')
          })
        },
      }
    },
    invalidateSkills,
  })
  const remoteRuntime = createRemoteWorkspaceRuntime(ctx, platform, host?.supportsSubprocess)
  const readRemoteEnabled = () => ('get' in config.remote ? config.remote.get() : config.remote).enabled
  let remoteEnabled = readRemoteEnabled()
  remoteRuntime.setHostEnabled(remoteEnabled)
  remoteRuntime.start()
  const disposeRemoteSettings = ctx.on('loader/volatile-update', () => {
    remoteEnabled = readRemoteEnabled()
    remoteRuntime.setHostEnabled(remoteEnabled)
  })
  const remoteViews = new RemoteViewRegistry(remoteRuntime, platform, view => mountRemoteViewMux(ctx, view))
  const disposeRemoteViews = mountRemoteViewHttp(ctx, remoteViews)
  const disposeRemoteApi = mountRemoteLocalApi(ctx, platform, remoteRuntime, remoteViews, {
    enabled: () => remoteEnabled,
    setEnabled: async enabled => {
      await ctx.settings.update(OWNDSH_SETTINGS_ENTRY, { remote: { enabled } })
      remoteEnabled = enabled
      remoteRuntime.setHostEnabled(enabled)
    },
  })
  ctx.effect(() => registerEnterpriseGateway(ctx, {
    platform,
    harnessVersion: HARNESS_VERSION,
    bundleVersion: BUNDLE_VERSION,
  }), 'enterpriseGateway.registration')
  ctx.inject(['pluginMarket'], scope => {
    const market = mountEnterpriseMarket(ctx.webServer, platform, scope.pluginMarket, scope.logger, ctx.settings.documentPath)
    scope.on('plugin-market/changed', market.refresh)
    scope.effect(() => market.dispose, 'owndsh.market')
  })
  ctx.effect(() => () => {
    remoteRuntime.dispose()
    disposeRemoteApi()
    disposeRemoteViews()
    remoteViews.dispose()
    disposeRemoteSettings()
  }, 'owndsh.lifecycle')
}
