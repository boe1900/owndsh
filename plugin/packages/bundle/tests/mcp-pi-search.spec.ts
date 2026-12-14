import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  Bm25Ranker,
  createToolSearchDocument,
  normalizeMcpExposure,
  resolveMcpToolExposure,
  resolveMcpToolExposureOptional,
  tokenize,
} from '../src/mcp-pi-search.js'

describe('vendored Pi MCP search logic', () => {
  it('tokenizes English names and ranks schema metadata', () => {
    expect(tokenize('listIssues for GitHub_repo')).toEqual(['list', 'issue', 'git', 'hub', 'repo'])
    const documents = [
      createToolSearchDocument({
        name: 'mcp__github__list_issues',
        description: 'List issues',
        parameters: { properties: { state: { description: 'open or closed' } } },
      }, { name: 'GitHub', description: 'Issue tracker' }),
      createToolSearchDocument({ name: 'mcp__github__create_pull_request', description: 'Open a pull request' }),
    ]
    expect(new Bm25Ranker().rank('closed', documents, 8).map(match => match.name)).toEqual(['mcp__github__list_issues'])
    expect(documents[0]?.text).toContain('Issue tracker')
  })

  it('resolves exact overrides before wildcard and folds the legacy alias', () => {
    const config = {
      exposure: 'deferred' as const,
      toolExposure: { 'get_*': 'codemode' as const, get_me: 'direct' as const },
    }
    expect(resolveMcpToolExposure(config, 'get_me')).toBe('direct')
    expect(resolveMcpToolExposure(config, 'get_issue')).toBe('codemode')
    expect(resolveMcpToolExposure(config, 'list_issues')).toBe('deferred')
    expect(normalizeMcpExposure('codemode-deferred')).toBe('codemode')
  })

  it('preserves first-match order, whole names, aliases and per-agent fallback', () => {
    const config = { toolExposure: { 'get.**[x]?*end': 'codemode-deferred', 'get*': 'direct' } } as const
    expect(resolveMcpToolExposure(config, 'get.[x]?end')).toBe('codemode')
    expect(resolveMcpToolExposure(config, 'get.foo[x]?barend')).toBe('codemode')
    expect(resolveMcpToolExposure(config, 'getXxend')).toBe('direct')
    expect(resolveMcpToolExposure(config, 'get.[x]?ending')).toBe('direct')
    expect(resolveMcpToolExposureOptional(config, 'forget.[x]?end')).toBeUndefined()
    expect(resolveMcpToolExposure({}, 'other')).toBe('codemode')
  })

  it('does not let a wildcard consume a line terminator or overlap a required suffix', () => {
    const config = { exposure: 'hidden', toolExposure: { 'ab*b': 'direct' } } as const
    for (const separator of ['\n', '\r', '\u2028', '\u2029']) {
      expect(resolveMcpToolExposure(config, 'ab' + separator + 'b')).toBe('hidden')
    }
    expect(resolveMcpToolExposure(config, 'ab')).toBe('hidden')
    expect(resolveMcpToolExposure(config, 'ab工具b')).toBe('direct')
  })

  it('bounds a many-star miss in a separate process', () => {
    const moduleUrl = new URL('../src/mcp-pi-search.ts', import.meta.url)
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict'
      import { resolveMcpToolExposure } from ${JSON.stringify(moduleUrl.href)}
      const config = { toolExposure: { ['a*'.repeat(64) + 'b']: 'hidden', '*': 'direct' } }
      assert.equal(resolveMcpToolExposure(config, 'a'.repeat(256) + 'c'), 'direct')
      assert.equal(resolveMcpToolExposure(config, 'a'.repeat(256) + 'b'), 'hidden')
    `], { timeout: 2000 })
  })
})
