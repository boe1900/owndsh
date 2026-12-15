import type { EnterprisePlatformConfig } from './types.js'

export interface ResolvedConfig {
  readonly harnessVersion: string
  readonly bundleVersion: string
  readonly requestTimeoutMs: number
  readonly disposeTimeoutMs: number
  readonly callbackTimeoutMs: number
  readonly dshHome?: string
  readonly installationName?: string
}

export function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback
  if (!Number.isSafeInteger(resolved) || resolved <= 0) throw new TypeError(`${name} must be a positive safe integer`)
  return resolved
}

export function resolveBaseUrl(value: string | undefined): URL | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const baseUrl = new URL(value.trim())
  if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') {
    throw new TypeError('baseUrl must use http or https')
  }
  if (baseUrl.username !== '' || baseUrl.password !== '' || baseUrl.search !== '' || baseUrl.hash !== ''
    || (baseUrl.pathname !== '' && baseUrl.pathname !== '/')) {
    throw new TypeError('baseUrl must be an origin without credentials, query, fragment, or path')
  }
  baseUrl.pathname = '/'
  return baseUrl
}

export function resolveConfig(config: EnterprisePlatformConfig): ResolvedConfig {
  if (typeof config.harnessVersion !== 'string' || config.harnessVersion.length === 0
    || typeof config.bundleVersion !== 'string' || config.bundleVersion.length === 0) {
    throw new TypeError('harnessVersion and bundleVersion are required')
  }
  return {
    harnessVersion: config.harnessVersion,
    bundleVersion: config.bundleVersion,
    requestTimeoutMs: positiveInteger(config.requestTimeoutMs, 360_000, 'requestTimeoutMs'),
    disposeTimeoutMs: positiveInteger(config.disposeTimeoutMs, 3_000, 'disposeTimeoutMs'),
    callbackTimeoutMs: positiveInteger(config.callbackTimeoutMs, 5 * 60_000, 'callbackTimeoutMs'),
    ...(config.dshHome === undefined ? {} : { dshHome: config.dshHome }),
    ...(config.installationName === undefined ? {} : { installationName: config.installationName }),
  }
}
