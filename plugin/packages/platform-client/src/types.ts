import { z } from 'zod'
import {
  zBootstrapQuota,
  zRuntimePluginAssignment,
  zRuntimeSkills,
  zRequestId,
  zRevision,
  type EnterpriseErrorCode,
} from '@owndsh/contracts'
import type { HostRedirect } from './host.js'
import type { InstallationOptions } from './installation.js'

/** 不携带响应主体或凭据的稳定 Service 失败，并保留经过 Fetch 校验的 Retry-After。 */
export class EnterprisePlatformError extends Error {
  constructor(
    readonly code: EnterpriseErrorCode | 'ENT_AUTH_CANCELLED' | 'ENT_AUTH_TIMEOUT' | 'ENT_PLATFORM_DISPOSED',
    message: string,
    readonly retryable = false,
    readonly httpStatus?: number,
    readonly requestId?: string,
    readonly retryAfter?: string,
  ) {
    super(message)
    this.name = 'EnterprisePlatformError'
  }
}

/** 平台客户端所需的部署时与 Host 版本事实。 */
export interface EnterprisePlatformConfig {
  readonly baseUrl?: string
  readonly harnessVersion: string
  readonly bundleVersion: string
  readonly requestTimeoutMs?: number
  readonly disposeTimeoutMs?: number
  readonly callbackTimeoutMs?: number
  readonly dshHome?: string
  readonly installationName?: string
}

/** 不进入可序列化 bundle Config 的测试与 carrier seam。 */
export interface EnterprisePlatformInternals {
  readonly desktopProfile?: import('./desktop-profile.js').DesktopProfile
  readonly fetch?: typeof globalThis.fetch
  readonly redirect?: HostRedirect
  readonly openBrowser?: (url: string, signal: AbortSignal) => Promise<void>
  readonly now?: () => Date
  readonly createFlowId?: () => string
  readonly createState?: () => string
  readonly installation?: Omit<InstallationOptions, 'dshHome' | 'name'>
  /** 启动恢复退避参数；仅供测试控制时间，不进入可序列化运行时配置。 */
  readonly restoreRetryInitialMs?: number
  readonly restoreRetryMaxMs?: number
  readonly uninstallPlugin?: () => Promise<{ readonly restart?: () => void }>
  /** Called after a local OwnDsh skill mutation; the official filesystem provider owns the cache. */
  readonly invalidateSkills?: () => void
}

/** 本地 Client 界面渲染的固定生命周期。 */
export type EnterpriseConnectionState =
  | 'UNCONFIGURED'
  | 'SIGNED_OUT'
  | 'AUTHORIZING'
  | 'ENROLLING'
  | 'BOOTSTRAPPING'
  | 'READY'
  | 'CANCELLED'
  | 'FAILED'
  | 'REFRESHING'
  | 'AUTH_EXPIRED'
  | 'DEVICE_REVOKED'

const numericId = z.string().regex(/^[1-9][0-9]{0,18}$/)
const revision = zRevision
const installationId = z.uuid().regex(
  /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-4[0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}$/,
)
const reasoningEfforts = z.object({
  off: z.string().min(1).max(255).nullable().optional(),
  minimal: z.string().min(1).max(255).optional(),
  low: z.string().min(1).max(255).optional(),
  medium: z.string().min(1).max(255).optional(),
  high: z.string().min(1).max(255).optional(),
  xhigh: z.string().min(1).max(255).optional(),
  max: z.string().min(1).max(255).optional(),
}).strict()
const reasoningCompat = z.object({
  thinkingFormat: z.enum([
    'openai', 'qwen', 'qwen-chat-template', 'deepseek', 'zai', 'minimax', 'kimi', 'longcat',
  ]).optional(),
  supportsReasoningEffort: z.boolean().optional(),
}).strict()
const tokenLimitKeys = [
  'fiveHourTokenLimit', 'dailyTokenLimit', 'weeklyTokenLimit', 'monthlyTokenLimit',
] as const
const bootstrapQuota = zBootstrapQuota
  .refine(quota => tokenLimitKeys.every(key => quota[key] === null
    || quota[key] <= BigInt(Number.MAX_SAFE_INTEGER)), 'quota token limit exceeds the client safe integer range')
  .transform(quota => ({
    ...quota,
    fiveHourTokenLimit: quota.fiveHourTokenLimit === null ? null : Number(quota.fiveHourTokenLimit),
    dailyTokenLimit: quota.dailyTokenLimit === null ? null : Number(quota.dailyTokenLimit),
    weeklyTokenLimit: quota.weeklyTokenLimit === null ? null : Number(quota.weeklyTokenLimit),
    monthlyTokenLimit: quota.monthlyTokenLimit === null ? null : Number(quota.monthlyTokenLimit),
  }))

/** 严格脱敏 bootstrap 响应主体；凭据和 Session 正文没有 schema 席位。 */
export const zBootstrapSnapshot = z.object({
  revision,
  user: z.object({
    id: numericId,
    username: z.string().min(1).max(100),
    displayName: z.string().min(1).max(120),
    departmentId: numericId.nullable(),
  }).strict(),
  device: z.object({
    id: numericId,
    installationId,
    status: z.literal('ACTIVE'),
  }).strict(),
  models: z.array(z.object({
    alias: z.string().min(1).max(120),
    name: z.string().min(1).max(120).optional(),
    apiProtocol: z.enum(['openai-completions', 'openai-responses', 'anthropic-messages']),
    input: z.array(z.enum(['text', 'image'])).min(1).max(2).optional(),
    contextWindow: z.number().int().positive().safe().optional(),
    maxTokens: z.number().int().positive().safe().optional(),
    reasoningEfforts: z.union([z.literal(false), reasoningEfforts]).optional(),
    compat: reasoningCompat.optional(),
    isDefault: z.boolean(),
  }).strict()),
  quotas: z.array(bootstrapQuota),
  plugins: z.object({
    revision,
    assignments: z.array(zRuntimePluginAssignment).max(200),
  }).strict(),
  skills: zRuntimeSkills,
  sessionPolicy: z.object({
    enabled: z.boolean(),
    retentionDays: z.number().int().positive().safe(),
    maxBatchBytes: z.number().int().positive().safe(),
  }).strict(),
}).strict()

export type BootstrapSnapshot = z.infer<typeof zBootstrapSnapshot>

/** bootstrap 快照的标准平台响应 envelope。 */
export const zBootstrapResponse = z.object({
  data: zBootstrapSnapshot,
  requestId: zRequestId,
}).strict()

/** 从当前 bootstrap 拷贝的浏览器安全用户事实。 */
export interface EnterpriseStatusUser {
  readonly id: string
  readonly username: string
  readonly displayName: string
  readonly departmentId: string | null
}

/** 同时通过 ctx.enterprisePlatform 与本地 API 暴露的脱敏状态。 */
export interface EnterprisePlatformStatus {
  readonly state: EnterpriseConnectionState
  readonly bundleVersion: string
  readonly platformUrl: string | null
  readonly transport: 'webServer.register'
  readonly flowId?: string
  readonly user?: EnterpriseStatusUser
  readonly revision?: number
  readonly connectedAt?: string
  readonly errorCode?: string
}

/** 浏览器登录事务启动后立即返回的结果。 */
export interface EnterpriseLoginFlow {
  readonly flowId: string
}
