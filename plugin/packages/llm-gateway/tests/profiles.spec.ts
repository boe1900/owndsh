import type { BootstrapSnapshot } from '@owndsh/platform-client'
import { describe, expect, it } from 'vitest'
import {
  buildEnterpriseProfiles,
  ENTERPRISE_DEFAULT_MODEL,
} from '../src/index.js'

function snapshot(): BootstrapSnapshot {
  return {
    revision: 1,
    user: { id: '1', username: 'u', displayName: 'U', departmentId: null },
    device: { id: '2', installationId: '123e4567-e89b-42d3-a456-426614174010', status: 'ACTIVE' },
    models: [
      { alias: 'chat', apiProtocol: 'openai-completions', isDefault: false },
      {
        alias: 'gpt', name: 'GPT', apiProtocol: 'openai-responses', input: ['text', 'image'], contextWindow: 128_000,
        maxTokens: 16_384, reasoningEfforts: { off: null, xhigh: 'xhigh' }, isDefault: true,
      },
      { alias: 'claude', apiProtocol: 'anthropic-messages', isDefault: false },
    ],
    quotas: [],
    plugins: { revision: 1, assignments: [] },
    skills: { revision: 1, skills: [] },
    sessionPolicy: { enabled: false, retentionDays: 90, maxBatchBytes: 1_048_576 },
  }
}

describe('buildEnterpriseProfiles', () => {
  it('projects only official routes and keeps the dynamic default sentinel', () => {
    const profiles = buildEnterpriseProfiles(
      snapshot(),
      'http://127.0.0.1:3000/v1',
      'Bearer local-secret',
    )
    expect(Object.keys(profiles)).toEqual([
      'enterprise-openai-completions',
      'enterprise-openai-responses',
      'enterprise-anthropic-messages',
      'enterprise',
    ])
    expect(profiles['enterprise']?.api).toBe('openai-responses')
    expect(profiles['enterprise']?.models?.[0]).toMatchObject({
      id: ENTERPRISE_DEFAULT_MODEL,
      input: ['text', 'image'],
      reasoningEfforts: { off: null, xhigh: 'xhigh' },
    })
    expect(profiles['enterprise-openai-responses']?.retryPolicy).toBeUndefined()
    expect(profiles['enterprise-openai-responses']?.baseURL).toBe('http://127.0.0.1:3000/v1')
    expect(profiles['enterprise-openai-responses']?.headers).toEqual({ authorization: 'Bearer local-secret' })
    expect(profiles['enterprise-anthropic-messages']?.baseURL).toBe('http://127.0.0.1:3000')
    expect(buildEnterpriseProfiles(undefined, 'http://127.0.0.1:3000/v1', 'Bearer local-secret')).toEqual({})
  })
})
