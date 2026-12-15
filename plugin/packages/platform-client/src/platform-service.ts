import { randomBytes, randomUUID } from 'node:crypto'
import { platform as hostPlatform } from 'node:os'
import { Context, Service } from '@deepseek-ai/cordis'
import type { AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { SettingsForms } from '@deepseek-ai/dsh-settings'
import {
  decodeEnterpriseError,
  zDeviceResponse,
  zTokenResponse,
  type DeviceEnrollRequest,
  type EnterpriseErrorCode,
} from '@owndsh/contracts'
import { positiveInteger, resolveBaseUrl, resolveConfig, type ResolvedConfig } from './platform-config.js'
import { accountProfileKey, DesktopProfile, type ProfileSelection } from './desktop-profile.js'
import { openSystemBrowser, openSystemPath } from './browser.js'
import { loadOrCreateInstallation, type InstallationRecord } from './installation.js'
import { rememberLegacyOwner } from './legacy-owner.js'
import { registerEnterpriseLocalApi, type WebServerRoutePort } from './local-api.js'
import { PkceLoopbackError } from './pkce.js'
import { authorizePlatform, browserLoginRequest } from './platform-authorization.js'
import { PLATFORM_GRANT_KEY, PlatformCredentialManager } from './platform-credentials.js'
import {
  EnterpriseSkillRuntime,
  type SkillArtifactDownload,
  type EnterpriseAvailableSkill,
  type EnterpriseInstalledSkill,
} from './skill-runtime.js'
import {
  EnterprisePlatformError,
  zBootstrapResponse,
  type BootstrapSnapshot,
  type EnterpriseLoginFlow,
  type EnterprisePlatformConfig,
  type EnterprisePlatformInternals,
  type EnterprisePlatformStatus,
} from './types.js'

const AUTH_PATH = '/enterprise/auth/v1'
const API_PATH = '/enterprise/api/v1'
export const OWNDSH_SETTINGS_ENTRY = 'owndsh'
const DEFAULT_RESTORE_RETRY_INITIAL_MS = 1_000
const DEFAULT_RESTORE_RETRY_MAX_MS = 60_000
const TRANSITIONAL_REQUEST_PATHS = new Set([
  `${AUTH_PATH}/logout`,
  `${API_PATH}/bootstrap`,
  `${API_PATH}/devices/enroll`,
])

declare module '@deepseek-ai/cordis' {
  interface Context {
    enterprisePlatform: EnterprisePlatformService
  }

  interface Events {
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
}

type LiveValue<T> = T | { get(): T }

function readLiveValue<T>(value: LiveValue<T> | undefined): T | undefined {
  if (value !== undefined && value !== null && typeof value === 'object' && 'get' in value
    && typeof value.get === 'function') return value.get()
  return value as T | undefined
}

function cloneStatus(status: EnterprisePlatformStatus): EnterprisePlatformStatus {
  return structuredClone(status)
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

/** Host 独占的企业控制面，也是内存平台 Token 的唯一读取者。 */
export class EnterprisePlatformService extends Service {
  static inject = ['webServer', 'credentials', 'authorization']

  private readonly config: ResolvedConfig
  private readonly fetch: typeof globalThis.fetch
  private readonly authorization: Context['authorization']
  private readonly desktop: DesktopProfile | undefined
  private readonly credentials: CredentialProvider
  private pendingProfile: ProfileSelection | undefined
  private readonly platformCredentials: PlatformCredentialManager
  private readonly openBrowser: (url: string, signal: AbortSignal) => Promise<void>
  private readonly now: () => Date
  private readonly createFlowId: () => string
  private readonly createState: () => string
  private readonly installation: Promise<InstallationRecord>
  private readonly skillRuntime: EnterpriseSkillRuntime
  private readonly lifetime = new AbortController()
  private readonly activeRequests = new Set<AbortController>()
  private readonly listeners = new Set<(status: EnterprisePlatformStatus) => void>()
  private readonly restoreRetryInitialMs: number
  private readonly restoreRetryMaxMs: number
  private readonly disposeLocalApi: () => void
  private readonly logger: Context['logger']

  private currentStatus: EnterprisePlatformStatus
  private baseUrl: URL | undefined
  private settings: SettingsForms | undefined
  private bootstrapSnapshot: BootstrapSnapshot | undefined
  private connectedAt: string | undefined
  private login: EnterpriseLoginFlow | undefined
  private loginTask: Promise<void> | undefined
  private refreshTask: Promise<void> | undefined
  private restoreRetryTimer: NodeJS.Timeout | undefined
  private restoreRetryMs: number
  private restoreOrigin: string | undefined
  private sessionGeneration = 0
  private loggingOut = false
  private configuring: string | undefined
  private disposed = false
  private disposeTask: Promise<void> | undefined
  private deviceRevoked = false

  constructor(
    ctx: Context & { readonly webServer: WebServerRoutePort, readonly credentials: CredentialProvider },
    config: EnterprisePlatformConfig,
    internals: EnterprisePlatformInternals = {},
  ) {
    const resolvedConfig = resolveConfig(config)
    const desktop = internals.desktopProfile ?? DesktopProfile.current()
    const baseUrl = resolveBaseUrl(desktop?.selection?.origin ?? readLiveValue(config.baseUrl as LiveValue<string>))
    super(ctx, 'enterprisePlatform')
    this.desktop = desktop
    this.credentials = ctx.credentials
    this.authorization = ctx.authorization
    this.config = resolvedConfig
    this.baseUrl = baseUrl
    this.fetch = internals.fetch ?? globalThis.fetch
    this.openBrowser = internals.openBrowser ?? openSystemBrowser
    this.logger = ctx.logger
    this.now = internals.now ?? (() => new Date())
    this.createFlowId = internals.createFlowId ?? randomUUID
    this.createState = internals.createState ?? (() => randomBytes(32).toString('base64url'))
    this.restoreRetryInitialMs = positiveInteger(
      internals.restoreRetryInitialMs, DEFAULT_RESTORE_RETRY_INITIAL_MS, 'restoreRetryInitialMs',
    )
    this.restoreRetryMaxMs = positiveInteger(
      internals.restoreRetryMaxMs, DEFAULT_RESTORE_RETRY_MAX_MS, 'restoreRetryMaxMs',
    )
    if (this.restoreRetryMaxMs < this.restoreRetryInitialMs) {
      throw new TypeError('restoreRetryMaxMs must be at least restoreRetryInitialMs')
    }
    this.restoreRetryMs = this.restoreRetryInitialMs
    this.currentStatus = {
      state: baseUrl === undefined ? 'UNCONFIGURED' : 'SIGNED_OUT',
      bundleVersion: this.config.bundleVersion,
      platformUrl: baseUrl?.origin ?? null,
      transport: 'webServer.register',
    }
    const installationHome = desktop?.root ?? this.config.dshHome
    this.installation = loadOrCreateInstallation({
      ...(installationHome === undefined ? {} : { dshHome: installationHome }),
      ...(this.config.installationName === undefined ? {} : { name: this.config.installationName }),
      ...internals.installation,
    })
    this.skillRuntime = new EnterpriseSkillRuntime({
      ...(this.config.dshHome === undefined ? {} : { dshHome: this.config.dshHome }),
      ...(internals.invalidateSkills === undefined ? {} : { invalidate: internals.invalidateSkills }),
    })
    this.platformCredentials = this.credentialsFor(ctx.credentials)
    void this.installation.catch(() => {
      this.transition('FAILED', { errorCode: 'ENT_PLATFORM_UNAVAILABLE' })
    })
    this.disposeLocalApi = registerEnterpriseLocalApi(ctx.webServer, {
      platform: {
        status: () => this.status(),
        refresh: () => this.refresh(),
        setServerUrl: serverUrl => this.setServerUrl(serverUrl),
        startLogin: () => this.startLogin(),
        cancelLogin: () => this.cancelLogin(),
        logout: () => this.logout(),
        bootstrap: () => this.bootstrap(),
        skills: () => this.skills(),
        availableSkills: () => this.availableSkills(),
        installSkill: name => this.installSkill(name),
        setSkillEnabled: (name, enabled) => this.setSkillEnabled(name, enabled),
        removeSkill: name => this.removeSkill(name),
        skillIcon: name => this.skillIcon(name),
        openSkillFile: name => this.openSkillFile(name),
        openSkillDirectory: name => this.openSkillDirectory(name),
      },
      ...(internals.uninstallPlugin === undefined ? {} : { uninstallPlugin: internals.uninstallPlugin }),
    })
    ctx.inject(['settings'], (settingsContext) => {
      const settings = settingsContext.settings
      this.settings = settings
      const unregisterGeneratedPage = settings.configure({ auto: false }, ctx.fiber)
      settingsContext.effect(() => () => {
        unregisterGeneratedPage()
        if (this.settings === settings) this.settings = undefined
      }, 'enterprisePlatform.settings')
    })
    ctx.on('loader/volatile-update', paths => {
      if (paths.some(path => path.length === 1 && path[0] === 'baseUrl')) {
        this.applyServerUrl(readLiveValue(config.baseUrl as LiveValue<string>))
      }
    })
    ctx.effect(() => () => this.dispose(), 'enterprisePlatform.dispose()')
    this.startSessionRestore()
  }

  /** 无活动会话时清理残留凭据并写入官方 settings；保存期间禁止开始登录。 */
  async setServerUrl(serverUrl: string): Promise<{ readonly serverUrl: string }> {
    this.assertOpen()
    if (this.desktop?.selection || this.configuring !== undefined || this.loggingOut || this.login !== undefined
      || ['READY', 'REFRESHING', 'BOOTSTRAPPING'].includes(this.currentStatus.state)) {
      throw new EnterprisePlatformError('ENT_PERMISSION_DENIED', 'logout before changing the server')
    }
    const resolved = resolveBaseUrl(serverUrl)
    if (resolved === undefined) throw new TypeError('serverUrl is required')
    const settings = this.settings
    if (settings === undefined) {
      throw new EnterprisePlatformError('ENT_PLATFORM_UNAVAILABLE', 'Harness settings are unavailable', true)
    }
    this.configuring = resolved.origin
    try {
      await this.platformCredentials.delete()
      await settings.update(OWNDSH_SETTINGS_ENTRY, { baseUrl: resolved.origin })
      this.applyServerUrl(resolved.origin)
      return { serverUrl: resolved.origin }
    } finally { this.configuring = undefined }
  }

  /** 幂等启动一个浏览器 PKCE 流程，并在浏览器完成前返回。 */
  async startLogin(): Promise<EnterpriseLoginFlow> {
    this.assertOpen()
    if (this.desktop?.selection || this.configuring !== undefined || this.loggingOut) {
      throw new EnterprisePlatformError('ENT_AUTH_REQUIRED', 'authentication transition is in progress')
    }
    this.requireBaseUrl()
    if (this.login !== undefined) return { flowId: this.login.flowId }
    if (['READY', 'REFRESHING', 'BOOTSTRAPPING'].includes(this.currentStatus.state)) {
      throw new EnterprisePlatformError('ENT_INVALID_REQUEST', 'logout before starting another login')
    }
    this.deviceRevoked = false
    this.clearSession()
    const transaction = { flowId: this.createFlowId() }
    this.login = transaction
    this.loginTask = authorizePlatform(this.authorization, session => this.runLogin(transaction, session))
      .then(async () => { if (this.login === transaction && !this.loggingOut) await this.activate() })
      .catch(error => { this.finishLoginFailure(transaction, error) })
      .finally(() => { if (this.login === transaction) this.login = undefined })
    this.transition('AUTHORIZING', transaction)
    return { ...transaction }
  }

  /** 中心可达时撤销当前会话，之后始终清空全部本地认证状态。 */
  async logout(): Promise<void> {
    this.assertOpen()
    if (this.loggingOut) return
    this.loggingOut = true
    this.clearRestoreRetry()
    for (const controller of this.activeRequests) controller.abort()
    this.cancelLogin()
    await this.loginTask
    let failure: unknown
    let revoked = this.deviceRevoked
    if (!revoked && this.currentStatus.state !== 'SIGNED_OUT' && this.currentStatus.state !== 'UNCONFIGURED') {
      try {
        await (await this.request(`${AUTH_PATH}/logout`, { method: 'POST', signal: AbortSignal.timeout(4_000) })).body?.cancel()
      } catch (error) {
        if (error instanceof EnterprisePlatformError && error.code === 'ENT_DEVICE_REVOKED') {
          revoked = true
          this.deviceRevoked = true
        } else if (!(error instanceof EnterprisePlatformError)
          || (error.code !== 'ENT_AUTH_REQUIRED' && error.code !== 'ENT_AUTH_SESSION_EXPIRED')) failure = error
      }
    }
    try {
      await this.platformCredentials.delete()
    } catch (error) {
      failure ??= error
    }
    this.clearSession()
    this.transition(revoked ? 'DEVICE_REVOKED' : this.baseUrl === undefined ? 'UNCONFIGURED' : 'SIGNED_OUT')
    this.loggingOut = false
    if (failure !== undefined) throw failure
  }

  /** 返回浏览器安全连接事实的副本。 */
  status(): EnterprisePlatformStatus {
    return cloneStatus(this.currentStatus)
  }

  /** Remote Host carrier 专用会话视图，不向 Client UI 暴露长期凭据。 */
  async remoteSession(signal?: AbortSignal): Promise<{
    readonly platformUrl: string
    readonly accessToken: string
    readonly deviceId: string
    readonly installationId: string
  }> {
    this.assertOpen()
    if (!['READY', 'REFRESHING'].includes(this.currentStatus.state)) {
      throw new EnterprisePlatformError('ENT_AUTH_REQUIRED', 'platform login is required')
    }
    await this.ensureAccessToken()
    const token = this.platformCredentials.accessToken()
    const snapshot = this.bootstrapSnapshot
    const installation = await this.installation
    if (token === undefined || snapshot === undefined) {
      throw new EnterprisePlatformError('ENT_AUTH_REQUIRED', 'platform login is required')
    }
    signal?.throwIfAborted()
    return {
      platformUrl: this.requireBaseUrl().origin,
      accessToken: token,
      deviceId: snapshot.device.id,
      installationId: installation.installationId,
    }
  }

  /** Remote carrier 收到设备撤销错误时调用；清理凭据并保留设备撤销终态。 */
  markDeviceRevoked(): void {
    if (this.disposed) return
    this.expireDevice()
  }

  /** 返回最新已校验 bootstrap 副本，永不返回平台凭据。 */
  bootstrap(): BootstrapSnapshot | undefined {
    return this.bootstrapSnapshot === undefined ? undefined : structuredClone(this.bootstrapSnapshot)
  }

  /** 读取 OwnDsh 专用全局 skill 的本地脱敏清单；不要求企业账号在线。 */
  skills(): Promise<readonly EnterpriseInstalledSkill[]> {
    this.assertOpen()
    return this.skillRuntime.list()
  }

  /** 返回已发布目录中尚未落地的 skill；安装事实只在本机维护。 */
  async availableSkills(): Promise<readonly EnterpriseAvailableSkill[]> {
    this.assertOpen()
    const snapshot = this.bootstrapSnapshot
    if (snapshot === undefined || !['READY', 'REFRESHING'].includes(this.currentStatus.state)) return []
    const installed = new Map((await this.skillRuntime.list()).map(skill => [skill.name, skill] as const))
    const seen = new Set<string>()
    return snapshot.skills.skills
      .filter(skill => {
        const local = installed.get(skill.metadata.name)
        return local === undefined || local.version !== skill.metadata.version || local.artifactSha256 !== skill.artifactSha256
      })
      .filter(skill => {
        if (seen.has(skill.metadata.name)) return false
        seen.add(skill.metadata.name)
        return true
      })
      .map(skill => {
        const local = installed.get(skill.metadata.name)
        return {
          releaseId: skill.releaseId,
          name: skill.metadata.name,
          displayName: skill.metadata.name,
          description: skill.metadata.description,
          ...(skill.metadata.categories?.[0] === undefined ? {} : { category: skill.metadata.categories[0] }),
          version: skill.metadata.version,
          userInvocable: skill.metadata.userInvocable,
          artifactSizeBytes: skill.artifactSizeBytes,
          artifactSha256: skill.artifactSha256,
          hasIcon: false as const,
          updateAvailable: local !== undefined,
          ...(local?.version === undefined ? {} : { installedVersion: local.version }),
        }
      })
  }

  /** 按用户选择下载并确认指定 skill 已进入本地专用目录。 */
  async installSkill(name: string): Promise<void> {
    this.assertOpen()
    const skill = this.bootstrapSnapshot?.skills.skills.find(value => value.metadata.name === name)
    if (skill === undefined) throw new EnterprisePlatformError('ENT_RESOURCE_NOT_FOUND', 'published skill is not available')
    const download: SkillArtifactDownload = async (releaseId, downloadSignal) => {
      const response = await this.request(`${API_PATH}/skills/${encodeURIComponent(releaseId)}/artifact`, { signal: downloadSignal })
      return new Uint8Array(await response.arrayBuffer())
    }
    await this.skillRuntime.install(skill, download, this.lifetime.signal)
  }

  /** 只改变当前本机的 Effective 开关，保留离线缓存。 */
  async setSkillEnabled(name: string, enabled: boolean): Promise<void> {
    this.assertOpen()
    await this.skillRuntime.setEnabled(name, enabled)
  }

  /** 只卸载当前本机副本，不修改 Server catalog。 */
  async removeSkill(name: string): Promise<void> {
    this.assertOpen()
    await this.skillRuntime.remove(name)
  }

  /** 由 Host 文件接缝打开本地 SKILL.md；绝对路径不进入 Client DTO。 */
  async openSkillFile(name: string): Promise<void> {
    this.assertOpen()
    await this.skillRuntime.assertInstalled(name)
    await openSystemPath(this.skillRuntime.resolveFile(name), new AbortController().signal)
  }

  /** 由 Host 文件接缝打开本地 skill 目录；绝对路径不进入 Client DTO。 */
  async openSkillDirectory(name: string): Promise<void> {
    this.assertOpen()
    await this.skillRuntime.assertInstalled(name)
    await openSystemPath(this.skillRuntime.resolveDirectory(name), new AbortController().signal)
  }

  /** 返回受控 `_icon.png` 字节；不存在时由本地 API 返回 404。 */
  async skillIcon(name: string): Promise<Uint8Array | undefined> {
    this.assertOpen()
    return this.skillRuntime.readIcon(name)
  }

  /** 用户打开设置或刷新目录时调用；并发刷新共享任务，闲置时没有定时请求。 */
  async refresh(): Promise<EnterprisePlatformStatus> {
    this.assertOpen()
    if (this.refreshTask !== undefined) {
      await this.refreshTask
    } else if (!this.loggingOut && ['READY', 'REFRESHING', 'FAILED'].includes(this.currentStatus.state)) {
      this.clearRestoreRetry()
      const task = this.bootstrapSnapshot === undefined
        ? this.restoreSession(this.requireBaseUrl()) : this.refreshBootstrap()
      this.refreshTask = task
      try { await task } finally { if (this.refreshTask === task) this.refreshTask = undefined }
    }
    return this.status()
  }

  /** 订阅 Host 内存状态快照；disposer 幂等移除监听器且不会暴露 Token。 */
  subscribe(listener: (status: EnterprisePlatformStatus) => void): () => void {
    this.assertOpen()
    this.listeners.add(listener)
    let subscribed = true
    return () => {
      if (!subscribed) return
      subscribed = false
      this.listeners.delete(listener)
    }
  }

  /**
   * 执行一次同源带认证的平台请求。
   * 该方法是唯一读取内存 Token 的代码路径。
   */
  async request(input: string | URL, init: RequestInit = {}): Promise<Response> {
    this.assertOpen()
    const baseUrl = this.requireBaseUrl()
    const url = new URL(input.toString(), baseUrl)
    const generation = this.sessionGeneration
    if (this.loggingOut && url.pathname !== `${AUTH_PATH}/logout`) {
      throw new EnterprisePlatformError('ENT_AUTH_REQUIRED', 'logout is in progress')
    }
    if (url.origin !== baseUrl.origin || url.username !== '' || url.password !== '') {
      throw new EnterprisePlatformError('ENT_INVALID_REQUEST', 'authenticated requests must stay on the platform origin')
    }
    const skillBootstrapRequest = url.pathname.startsWith(`${API_PATH}/skills/`)
    if (!TRANSITIONAL_REQUEST_PATHS.has(url.pathname) && !skillBootstrapRequest
      && this.currentStatus.state !== 'READY'
      && this.currentStatus.state !== 'REFRESHING') {
      throw new EnterprisePlatformError('ENT_AUTH_REQUIRED', 'enterprise platform is not ready')
    }
    await this.ensureAccessToken()
    if (generation !== this.sessionGeneration) throw new DOMException('enterprise session changed', 'AbortError')
    const headers = new Headers(init.headers)
    if (headers.has('authorization')) {
      throw new EnterprisePlatformError('ENT_INVALID_REQUEST', 'authorization header is managed by enterprisePlatform')
    }
    for (let attempt = 0; ; attempt++) {
      init.signal?.throwIfAborted()
      const token = this.platformCredentials.accessToken()
      if (token === undefined) throw new EnterprisePlatformError('ENT_AUTH_REQUIRED', 'platform login is required')
      headers.set('authorization', `Bearer ${token}`)
      const response = await this.executeFetch(url, { ...init, headers, redirect: 'error' })
      if (generation !== this.sessionGeneration) {
        await response.body?.cancel()
        throw new DOMException('enterprise session changed', 'AbortError')
      }
      if (response.ok) return response
      const error = await this.decodeResponseError(response)
      if (generation !== this.sessionGeneration) throw new DOMException('enterprise session changed', 'AbortError')
      // 服务端时钟或提前失效可先于本机期限；只在认证拒绝后续期并重放一次。
      if (response.status === 401 && attempt === 0 && !(init.body instanceof ReadableStream)
        && (error.code === 'ENT_AUTH_REQUIRED' || error.code === 'ENT_AUTH_SESSION_EXPIRED')) {
        if (this.platformCredentials.accessToken() === token) await this.ensureAccessToken(true)
        if (generation !== this.sessionGeneration) throw new DOMException('enterprise session changed', 'AbortError')
        continue
      }
      if (error.code === 'ENT_DEVICE_REVOKED') this.expireDevice()
      else if (error.code === 'ENT_AUTH_REQUIRED' || error.code === 'ENT_AUTH_SESSION_EXPIRED') {
        this.expireAuthentication(error.code)
      }
      throw error
    }
  }

  /** 中止登录、按需刷新与 fetch，关闭本地路由并等待停稳。 */
  dispose(): Promise<void> {
    if (this.disposeTask !== undefined) return this.disposeTask
    this.disposed = true
    this.disposeTask = this.performDispose()
    return this.disposeTask
  }

  private async performDispose(): Promise<void> {
    this.cancelLogin()
    this.lifetime.abort(new DOMException('enterprise platform disposed', 'AbortError'))
    for (const controller of this.activeRequests) controller.abort()
    this.disposeLocalApi()
    this.listeners.clear()
    this.clearSession()
    const pending = Promise.allSettled([
      this.installation,
      ...(this.loginTask === undefined ? [] : [this.loginTask]),
      ...(this.refreshTask === undefined ? [] : [this.refreshTask]),
      ...this.platformCredentials.pending(),
    ])
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new EnterprisePlatformError(
        'ENT_PLATFORM_DISPOSED', 'enterprise platform disposal timed out', true,
      )), this.config.disposeTimeoutMs)
      timer.unref()
    })
    try {
      await Promise.race([pending, timeout])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  private credentialsFor(provider: CredentialProvider): PlatformCredentialManager {
    return new PlatformCredentialManager(
      provider,
      this.installation,
      this.now,
      async (refreshBaseUrl, request, signal) => {
        const parsed = zTokenResponse.safeParse(await this.fetchPublicJsonAt(
          refreshBaseUrl,
          `${AUTH_PATH}/token`,
          { body: JSON.stringify(request), headers: { 'content-type': 'application/json' }, method: 'POST' },
          signal,
        ))
        if (!parsed.success) {
          throw new EnterprisePlatformError('ENT_PLATFORM_UNAVAILABLE', 'platform returned an invalid token', true)
        }
        return parsed.data.data
      },
      origin => !this.disposed && this.baseUrl?.origin === origin,
      () => { this.logger.warn('enterprise platform: failed to remove rejected refresh credential') },
    )
  }

  private async runLogin(transaction: EnterpriseLoginFlow, { signal, commit }: AuthorizationSession): Promise<void> {
    const baseUrl = this.requireBaseUrl()
    const installation = await this.installation
    signal.throwIfAborted()
    if (this.desktop?.selection === null && this.desktop.migrateSharedHistory) {
      await rememberLegacyOwner(this.desktop.root, installation, baseUrl, signal,
        provider => this.credentialsFor(provider),
        token => this.fetchPublicJsonAt(baseUrl, `${API_PATH}/bootstrap`, {
          headers: { authorization: `Bearer ${token}` },
        }, signal))
      signal.throwIfAborted()
    }
    const tokenRequest = await browserLoginRequest({
      baseUrl, signal,
      installationId: installation.installationId,
      state: this.createState(),
      timeoutMs: this.config.callbackTimeoutMs,
      openBrowser: this.openBrowser,
    })
    signal.throwIfAborted()
    const tokenResponse = zTokenResponse.parse(await this.fetchPublicJson(
      `${AUTH_PATH}/token`,
      { body: JSON.stringify(tokenRequest), headers: { 'content-type': 'application/json' }, method: 'POST' },
      signal,
    ))
    signal.throwIfAborted()
    this.platformCredentials.stageLogin(tokenResponse.data, baseUrl.origin, installation.installationId)
    this.transition('ENROLLING', { flowId: transaction.flowId })

    const enrollRequest: DeviceEnrollRequest = {
      installationId: installation.installationId,
      name: installation.name,
      platform: hostPlatform(),
      harnessVersion: this.config.harnessVersion,
      enterpriseBundleVersion: this.config.bundleVersion,
    }
    const enrolled = zDeviceResponse.parse(await (await this.request(`${API_PATH}/devices/enroll`, {
      body: JSON.stringify(enrollRequest),
      headers: {
        'content-type': 'application/json',
        ...(this.desktop?.selection === null ? { 'X-OwnDsh-Account-Profile': 'v1' } : {}),
      },
      method: 'POST',
      signal,
    })).json())
    if (enrolled.data.status !== 'ACTIVE') {
      throw new EnterprisePlatformError('ENT_DEVICE_REVOKED', 'enterprise device is revoked')
    }
    signal.throwIfAborted()
    if (this.desktop?.selection === null) {
      if (enrolled.data.installationId !== installation.installationId) {
        throw new EnterprisePlatformError('ENT_DEVICE_REVOKED', 'enrollment does not match this installation')
      }
      this.pendingProfile = {
        origin: baseUrl.origin,
        key: accountProfileKey(baseUrl.origin, enrolled.data.userId, enrolled.data.id),
      }
    }
    this.transition('BOOTSTRAPPING', transaction)
    await this.loadBootstrap(signal, commit)
  }

  private async ensureAccessToken(force = false): Promise<void> {
    if (!force && !this.platformCredentials.needsRefresh(0)) return
    const generation = this.sessionGeneration
    try {
      const refreshed = await this.platformCredentials.refresh(this.requireBaseUrl(), this.lifetime.signal)
      if (generation !== this.sessionGeneration) throw new DOMException('enterprise session changed', 'AbortError')
      if (refreshed) return
    } catch (error) {
      if (generation !== this.sessionGeneration) throw error
      if (error instanceof EnterprisePlatformError && error.code === 'ENT_DEVICE_REVOKED') {
        this.expireDevice()
      } else if (error instanceof EnterprisePlatformError
        && (error.code === 'ENT_AUTH_REQUIRED' || error.code === 'ENT_AUTH_SESSION_EXPIRED')) {
        this.expireAuthentication(error.code)
      }
      throw error
    }
    this.expireAuthentication('ENT_AUTH_SESSION_EXPIRED')
    throw new EnterprisePlatformError('ENT_AUTH_SESSION_EXPIRED', 'platform session expired')
  }

  private startSessionRestore(): void {
    const baseUrl = this.baseUrl
    // Never restore a credential left by an interrupted login in the neutral Host.
    if (this.desktop?.selection === null) return
    if (this.disposed || baseUrl === undefined || this.restoreOrigin === baseUrl.origin) return
    this.restoreOrigin = baseUrl.origin
    this.transition('BOOTSTRAPPING')
    const task = this.restoreSession(baseUrl)
    this.refreshTask = task
    void task.then(
      () => { if (this.refreshTask === task) this.refreshTask = undefined },
      () => { if (this.refreshTask === task) this.refreshTask = undefined },
    )
  }

  private async restoreSession(baseUrl: URL): Promise<void> {
    const generation = this.sessionGeneration
    try {
      if (this.desktop?.selection === null && !this.platformCredentials.hasPendingLogin()) return
      const restored = this.platformCredentials.accessToken() === undefined
        ? await this.platformCredentials.refresh(baseUrl, this.lifetime.signal) : true
      if (this.disposed || generation !== this.sessionGeneration || this.baseUrl?.origin !== baseUrl.origin) return
      if (!restored) { this.clearRestoreRetry(); this.transition('SIGNED_OUT'); return }
      this.transition('BOOTSTRAPPING')
      await this.loadBootstrap(this.lifetime.signal)
      if (this.disposed || generation !== this.sessionGeneration || this.baseUrl?.origin !== baseUrl.origin) return
      this.clearRestoreRetry()
      await this.activate()
    } catch (error) {
      if (this.disposed || isAbort(error) || generation !== this.sessionGeneration || this.baseUrl?.origin !== baseUrl.origin) return
      if (error instanceof EnterprisePlatformError && error.code === 'ENT_DEVICE_REVOKED') {
        this.expireDevice()
        return
      }
      if (error instanceof EnterprisePlatformError
        && (error.code === 'ENT_AUTH_REQUIRED' || error.code === 'ENT_AUTH_SESSION_EXPIRED')) {
        this.expireAuthentication(error.code)
        return
      }
      const code = error instanceof EnterprisePlatformError ? error.code : 'ENT_PLATFORM_UNAVAILABLE'
      if (this.platformCredentials.hasPendingLogin() || (error instanceof EnterprisePlatformError && !error.retryable)) {
        this.transition('FAILED', { errorCode: code })
        return
      }
      this.transition('REFRESHING', { errorCode: code })
      this.scheduleRestoreRetry(baseUrl)
    }
  }

  private scheduleRestoreRetry(baseUrl: URL): void {
    if (this.disposed || this.baseUrl?.origin !== baseUrl.origin || this.restoreRetryTimer !== undefined) return
    const delay = Math.min(this.restoreRetryMs, this.restoreRetryMaxMs)
    this.restoreRetryMs = Math.min(delay * 2, this.restoreRetryMaxMs)
    this.restoreRetryTimer = setTimeout(() => {
      this.restoreRetryTimer = undefined
      if (this.disposed || this.baseUrl?.origin !== baseUrl.origin) return
      this.restoreOrigin = undefined
      this.startSessionRestore()
    }, delay)
    this.restoreRetryTimer.unref()
  }

  private async fetchPublicJson(path: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
    return this.fetchPublicJsonAt(this.requireBaseUrl(), path, init, signal)
  }

  private async fetchPublicJsonAt(
    baseUrl: URL,
    path: string,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await this.executeFetch(new URL(path, baseUrl), { ...init, signal, redirect: 'error' })
    if (!response.ok) throw await this.decodeResponseError(response)
    try {
      return await response.json()
    } catch {
      throw new EnterprisePlatformError('ENT_PLATFORM_UNAVAILABLE', 'platform returned invalid JSON', true, response.status)
    }
  }

  private async loadBootstrap(signal: AbortSignal, commit?: AuthorizationSession['commit']): Promise<void> {
    const generation = this.sessionGeneration
    const response = await this.request(`${API_PATH}/bootstrap`, { signal })
    let value: unknown
    try {
      value = await response.json()
    } catch {
      throw new EnterprisePlatformError('ENT_PLATFORM_UNAVAILABLE', 'platform returned invalid bootstrap JSON', true)
    }
    const parsed = zBootstrapResponse.safeParse(value)
    if (!parsed.success) {
      this.logger.warn(
        'enterprise platform: invalid bootstrap schema %o',
        parsed.error.issues.map(issue => ({ code: issue.code, path: issue.path })),
      )
      throw new EnterprisePlatformError('ENT_PLATFORM_UNAVAILABLE', 'platform returned an invalid bootstrap', true)
    }
    const installation = await this.installation
    if (generation !== this.sessionGeneration) throw new DOMException('enterprise session changed', 'AbortError')
    if (parsed.data.data.device.installationId !== installation.installationId) {
      throw new EnterprisePlatformError('ENT_DEVICE_REVOKED', 'bootstrap device does not match this installation')
    }
    const origin = this.requireBaseUrl().origin
    const expected = this.desktop?.selection ?? this.pendingProfile
    if (this.desktop && expected?.key !== accountProfileKey(origin, parsed.data.data.user.id, parsed.data.data.device.id)) {
      throw new EnterprisePlatformError('ENT_AUTH_SESSION_EXPIRED', 'desktop account does not match this profile')
    }
    if (commit) await this.platformCredentials.commitLogin(commit)
    else if (this.platformCredentials.hasPendingLogin()) {
      await authorizePlatform(this.authorization, session => this.platformCredentials.commitLogin(session.commit))
    }
    if (generation !== this.sessionGeneration) throw new DOMException('enterprise session changed', 'AbortError')
    if (this.desktop?.selection === null) return
    this.bootstrapSnapshot = parsed.data.data
    this.connectedAt = this.now().toISOString()
  }

  private async activate(): Promise<void> {
    if (this.disposed || this.loggingOut) return
    if (this.desktop?.selection !== null) {
      this.desktop?.verified()
      this.transition('READY')
      return
    }
    const target = this.pendingProfile
    if (!target) throw new Error('Missing verified desktop profile')
    // Only the new Host may unlock the workspace and start skills, models or remote access.
    await this.desktop.enter(target, this.credentials, () =>
      !this.disposed && !this.loggingOut && this.pendingProfile === target)
  }

  private async refreshBootstrap(): Promise<void> {
    if (this.disposed) return
    const generation = this.sessionGeneration
    const previousRevision = this.bootstrapSnapshot?.revision
    try {
      await this.ensureAccessToken()
      await this.loadBootstrap(this.lifetime.signal)
      if (this.currentStatus.state !== 'READY' || this.bootstrapSnapshot?.revision !== previousRevision) {
        this.transition('READY')
      }
    } catch (error) {
      if (this.disposed || isAbort(error) || generation !== this.sessionGeneration) return
      if (error instanceof EnterprisePlatformError && error.code === 'ENT_DEVICE_REVOKED') {
        this.expireDevice()
        return
      }
      if (error instanceof EnterprisePlatformError
        && (error.code === 'ENT_AUTH_REQUIRED' || error.code === 'ENT_AUTH_SESSION_EXPIRED')) {
        this.expireAuthentication(error.code)
        return
      }
      const code = error instanceof EnterprisePlatformError ? error.code : 'ENT_PLATFORM_UNAVAILABLE'
      this.transition('REFRESHING', { errorCode: code })
    }
  }

  private async executeFetch(input: URL, init: RequestInit): Promise<Response> {
    const controller = new AbortController()
    this.activeRequests.add(controller)
    const signals = [controller.signal, this.lifetime.signal]
    if (init.signal !== null && init.signal !== undefined) signals.push(init.signal)
    const isEventStream = new Headers(init.headers).get('accept')?.toLowerCase().includes('text/event-stream') === true
    const timeout = isEventStream ? undefined : setTimeout(
      () => controller.abort(new DOMException('platform request timed out', 'TimeoutError')),
      this.config.requestTimeoutMs,
    )
    timeout?.unref()
    try {
      return await this.fetch(input, { ...init, signal: AbortSignal.any(signals) })
    } catch (error) {
      if (init.signal?.aborted === true || this.lifetime.signal.aborted || isAbort(error)) throw error
      throw new EnterprisePlatformError('ENT_PLATFORM_UNAVAILABLE', 'enterprise platform is unavailable', true)
    } finally {
      if (timeout !== undefined) clearTimeout(timeout)
      this.activeRequests.delete(controller)
    }
  }

  private async decodeResponseError(response: Response): Promise<EnterprisePlatformError> {
    try {
      const error = decodeEnterpriseError(await response.json())
      return new EnterprisePlatformError(
        error.code,
        'enterprise platform request failed',
        error.retryable,
        response.status,
        String(error.requestId),
        response.headers.get('retry-after') ?? undefined,
      )
    } catch {
      const code: EnterpriseErrorCode = response.status === 401
        ? 'ENT_AUTH_REQUIRED'
        : response.status === 403
          ? 'ENT_PERMISSION_DENIED'
          : response.status === 400
            ? 'ENT_INVALID_REQUEST'
            : 'ENT_PLATFORM_UNAVAILABLE'
      return new EnterprisePlatformError(
        code,
        'enterprise platform returned an invalid error',
        response.status >= 500,
        response.status,
        undefined,
        response.headers.get('retry-after') ?? undefined,
      )
    }
  }

  private finishLoginFailure(transaction: EnterpriseLoginFlow, error: unknown): void {
    if (this.disposed || this.login !== transaction) return
    const retryBootstrap = this.currentStatus.state === 'BOOTSTRAPPING'
      && error instanceof EnterprisePlatformError && error.retryable && this.platformCredentials.hasPendingLogin()
    if (!retryBootstrap) this.clearSession()
    if (error instanceof PkceLoopbackError && error.code === 'ENT_AUTH_CANCELLED'
      || isAbort(error)) {
      this.transition('CANCELLED', { flowId: transaction.flowId, errorCode: 'ENT_AUTH_CANCELLED' })
      return
    }
    if (error instanceof PkceLoopbackError) {
      this.transition('FAILED', { flowId: transaction.flowId, errorCode: error.code })
      return
    }
    const code = error instanceof EnterprisePlatformError ? error.code : 'ENT_PLATFORM_UNAVAILABLE'
    if (code === 'ENT_DEVICE_REVOKED') this.transition('DEVICE_REVOKED', { errorCode: code })
    else this.transition('FAILED', { flowId: transaction.flowId, errorCode: code })
  }

  private cancelLogin(silent = false): boolean {
    const transaction = this.login
    if (transaction === undefined) return false
    if (silent) this.login = undefined
    this.authorization.cancel(PLATFORM_GRANT_KEY)
    return true
  }

  private expireAuthentication(code: 'ENT_AUTH_REQUIRED' | 'ENT_AUTH_SESSION_EXPIRED'): void {
    this.platformCredentials.discard()
    this.clearSession()
    this.transition('AUTH_EXPIRED', { errorCode: code })
  }

  private expireDevice(): void {
    const alreadyRevoked = this.deviceRevoked && this.currentStatus.state === 'DEVICE_REVOKED'
    this.deviceRevoked = true
    this.cancelLogin(true)
    this.platformCredentials.discard()
    if (alreadyRevoked) return
    this.clearSession()
    this.transition('DEVICE_REVOKED', { errorCode: 'ENT_DEVICE_REVOKED' })
  }

  private clearSession(): void {
    this.sessionGeneration++
    this.clearRestoreRetry()
    this.platformCredentials.clearAccess()
    this.pendingProfile = undefined
    this.bootstrapSnapshot = undefined
    this.connectedAt = undefined
  }

  private clearRestoreRetry(): void {
    if (this.restoreRetryTimer !== undefined) clearTimeout(this.restoreRetryTimer)
    this.restoreRetryTimer = undefined
    this.restoreRetryMs = this.restoreRetryInitialMs
  }

  private applyServerUrl(serverUrl: string | undefined): void {
    if (this.desktop?.selection) return
    const next = resolveBaseUrl(serverUrl)
    if (next?.origin === this.baseUrl?.origin) return
    this.cancelLogin(true)
    this.clearSession()
    for (const controller of this.activeRequests) {
      controller.abort(new DOMException('enterprise server changed', 'AbortError'))
    }
    this.baseUrl = next
    this.deviceRevoked = false
    this.restoreOrigin = undefined
    this.transition(next === undefined ? 'UNCONFIGURED' : 'SIGNED_OUT')
    this.startSessionRestore()
  }

  private requireBaseUrl(): URL {
    if (this.baseUrl === undefined) {
      throw new EnterprisePlatformError('ENT_INVALID_REQUEST', 'enterprise server is not configured')
    }
    return this.baseUrl
  }

  private transition(
    state: EnterprisePlatformStatus['state'],
    detail: { readonly flowId?: string; readonly errorCode?: string } = {},
  ): void {
    if (this.disposed) return
    if (state === 'SIGNED_OUT' && this.deviceRevoked) return
    if (state === 'DEVICE_REVOKED') this.deviceRevoked = true
    const snapshot = this.bootstrapSnapshot
    this.currentStatus = {
      state,
      bundleVersion: this.config.bundleVersion,
      platformUrl: this.baseUrl?.origin ?? null,
      transport: 'webServer.register',
      ...detail,
      ...(snapshot === undefined ? {} : {
        user: snapshot.user,
        revision: snapshot.revision,
        ...(this.connectedAt === undefined ? {} : { connectedAt: this.connectedAt }),
      }),
    }
    if (state === 'SIGNED_OUT' || state === 'AUTH_EXPIRED' || state === 'DEVICE_REVOKED'
      || state === 'FAILED' || state === 'UNCONFIGURED') {
      this.desktop?.leave()
    }
    const published = this.status()
    for (const listener of this.listeners) {
      try {
        listener(published)
      } catch {
        this.logger.warn('enterprise platform: status subscriber failed')
      }
    }
  }

  private assertOpen(): void {
    if (this.disposed) throw new EnterprisePlatformError('ENT_PLATFORM_DISPOSED', 'enterprise platform is disposed')
  }
}
