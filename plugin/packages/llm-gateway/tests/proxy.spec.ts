/**
 * [INPUT]: 依赖 Node fetch、认证代理、可控平台 port 和锁定官方客户端的三种协议实现
 * [OUTPUT]: 验证认证、32 MiB 请求边界、上传未完成时可读的完整 413、SSE relay、Retry-After 及官方客户端流内失败
 * [POS]: llm-gateway 的认证代理回归，锁住 Desktop/Web 共用且不经浏览器 carrier 的模型长流
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire, findPackageJSON } from 'node:module'
import { pathToFileURL } from 'node:url'
import { EnterprisePlatformError } from '@owndsh/platform-client'
import { startEnterpriseProxy, type EnterpriseProxyHandle } from '../src/index.js'

describe('startEnterpriseProxy', () => {
  const proxies: EnterpriseProxyHandle[] = []

  afterEach(async () => {
    await Promise.all(proxies.splice(0).map(proxy => proxy.dispose()))
  })

  it('marks every platform relay as SSE and replaces local adapter auth', async () => {
    const request = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      expect(headers.get('accept')).toBe('text/event-stream, application/json')
      expect(headers.get('authorization')).toBeNull()
      return new Response('data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    })
    const proxy = await startEnterpriseProxy({
      platform: { request },
      harnessVersion: '0.1.0-rc.7',
      bundleVersion: '0.1.0',
    })
    proxies.push(proxy)

    const denied = await fetch(`${proxy.baseURL}/responses`, {
      method: 'POST',
      body: '{}',
    })
    expect(denied.status).toBe(403)
    expect(request).not.toHaveBeenCalled()

    const response = await fetch(`${proxy.baseURL}/responses`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: proxy.authorization,
        'content-type': 'application/json',
      },
      body: '{"model":"enterprise/default","stream":true}',
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('data: [DONE]\n\n')
    expect(request).toHaveBeenCalledWith('/enterprise/gateway/v1/responses', expect.objectContaining({
      method: 'POST',
    }))
  })

  it('forwards a request at the 32 MiB limit without changing its bytes', async () => {
    const body = Buffer.alloc(32 * 1024 * 1024, 0x20)
    body.write('{"model":"enterprise/default","stream":true}')
    const request = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      expect(body.equals(init?.body as Uint8Array)).toBe(true)
      return new Response('data: [DONE]\n\n')
    })
    const proxy = await startEnterpriseProxy({ platform: { request }, harnessVersion: '0.2.2-rc.5', bundleVersion: '0.1.0' })
    proxies.push(proxy)

    const response = await fetch(`${proxy.baseURL}/chat/completions`, {
      method: 'POST',
      headers: { authorization: proxy.authorization, 'content-type': 'application/json' },
      body,
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('data: [DONE]\n\n')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each(['content-length', 'chunked'])('returns 413 for %s requests above 32 MiB without forwarding', async (framing) => {
    const request = vi.fn()
    const proxy = await startEnterpriseProxy({ platform: { request }, harnessVersion: '0.2.2-rc.5', bundleVersion: '0.1.0' })
    proxies.push(proxy)
    const mib = 1024 * 1024
    const signal = AbortSignal.timeout(4000)
    let sent = 0
    const chunked = new ReadableStream<Uint8Array>({
      pull(controller) {
        const length = Math.min(mib, 32 * mib + 1 - sent)
        controller.enqueue(new Uint8Array(length))
        sent += length
        if (sent === 32 * mib + 1) controller.close()
      },
    })
    const response = await fetch(`${proxy.baseURL}/messages`, {
      method: 'POST',
      headers: { authorization: proxy.authorization, 'content-type': 'application/json' },
      body: framing === 'chunked' ? chunked : Buffer.alloc(32 * mib + 1),
      duplex: 'half',
      signal,
    } as RequestInit)
    expect(response.status).toBe(413)
    expect(response.headers.get('connection')).toBe('close')
    expect(response.headers.get('retry-after')).toBeNull()
    expect(await response.json()).toEqual({
      error: { code: 'ENT_REQUEST_TOO_LARGE', message: expect.stringContaining('32 MiB') },
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('delivers a complete 413 while a fixed-length upload is still open', async () => {
    const request = vi.fn()
    const proxy = await startEnterpriseProxy({ platform: { request }, harnessVersion: '0.2.2-rc.5', bundleVersion: '0.1.0' })
    proxies.push(proxy)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1))
      },
    })

    const response = await fetch(`${proxy.baseURL}/messages`, {
      method: 'POST',
      headers: { authorization: proxy.authorization, 'content-length': String(32 * 1024 * 1024 + 1) },
      body,
      duplex: 'half',
      signal: AbortSignal.timeout(4000),
    } as RequestInit)
    const errorBody = await response.text()
    expect(response.status).toBe(413)
    expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(errorBody)))
    expect(JSON.parse(errorBody)).toHaveProperty('error.code', 'ENT_REQUEST_TOO_LARGE')
    expect(request).not.toHaveBeenCalled()
  })

  it('marks non-retryable 429 errors as terminal quota failures', async () => {
    const proxy = await startEnterpriseProxy({
      platform: {
        request: () => Promise.reject(new EnterprisePlatformError(
          'ENT_QUOTA_DAILY_EXCEEDED',
          'enterprise platform request failed',
          false,
          429,
          'req_quota',
        )),
      },
      harnessVersion: '0.1.0-rc.7',
      bundleVersion: '0.1.0',
    })
    proxies.push(proxy)

    const response = await fetch(`${proxy.baseURL}/responses`, {
      method: 'POST',
      headers: { authorization: proxy.authorization },
      body: '{}',
    })

    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({
      error: {
        code: 'ENT_QUOTA_DAILY_EXCEEDED',
        message: 'enterprise platform request failed',
        type: 'quota_exceeded',
        request_id: 'req_quota',
      },
    })
  })

  it('preserves retryable upstream 429 and Retry-After for the official adapter', async () => {
    const proxy = await startEnterpriseProxy({
      platform: {
        request: () => Promise.reject(new EnterprisePlatformError(
          'ENT_UPSTREAM_RATE_LIMITED',
          'enterprise platform request failed',
          true,
          429,
          'req_rate',
          '7',
        )),
      },
      harnessVersion: '0.1.1-rc.2',
      bundleVersion: '0.1.0',
    })
    proxies.push(proxy)

    const response = await fetch(`${proxy.baseURL}/responses`, {
      method: 'POST',
      headers: { authorization: proxy.authorization },
      body: '{}',
    })

    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('7')
    expect(await response.json()).toEqual({
      error: {
        code: 'ENT_UPSTREAM_RATE_LIMITED',
        message: 'enterprise platform request failed',
        request_id: 'req_rate',
      },
    })
  })

  it.each(['openai-completions', 'openai-responses', 'anthropic-messages'])(
    'reports a first-event gateway error to the official %s client', async (api) => {
      const errorCode = 'ENT_UPSTREAM_INVALID_RESPONSE'
      const event = api === 'openai-responses'
        ? { type: 'error', code: errorCode, message: errorCode }
        : { ...(api === 'anthropic-messages' ? { type: 'error' } : {}),
          error: { type: 'api_error', code: errorCode, message: errorCode } }
      const wire = ': enterprise-gateway\n\n'
        + (api === 'openai-completions' ? '' : 'event: error\n')
        + `data: ${JSON.stringify(event)}\n\n`
      const request = vi.fn(async () => new Response(wire, {
        headers: { 'content-type': 'text/event-stream' },
      }))
      const proxy = await startEnterpriseProxy({ platform: { request }, harnessVersion: '0.1.1-rc.2', bundleVersion: '0.1.0' })
      proxies.push(proxy)

      const require = createRequire(import.meta.url)
      const officialEntry = pathToFileURL(require.resolve('@deepseek-ai/dsh-llm-pi-ai'))
      const packageJson = findPackageJSON('@earendil-works/pi-ai', officialEntry)!
      const { stream } = await import(new URL(`dist/api/${api}.js`, pathToFileURL(packageJson)).href)
      const model = {
        id: 'review-model', name: 'Review', api, provider: 'enterprise', reasoning: false, input: ['text'],
        baseUrl: proxy.baseURL,
        contextWindow: 4096, maxTokens: 128, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }
      const events = []
      for await (const result of stream(model, {
        messages: [{ role: 'user', content: 'test', timestamp: Date.now() }],
      }, { apiKey: 'unused', headers: { authorization: proxy.authorization }, maxRetries: 0 })) events.push(result)
      expect(events.at(-1)?.type).toBe('error')
      expect(events.at(-1)?.error.errorMessage).toContain(errorCode)
      expect(events.some(event => event.type === 'done')).toBe(false)
      expect(request).toHaveBeenCalledTimes(1)
    },
  )
})
