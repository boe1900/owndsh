import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillFileSystem from '@deepseek-ai/dsh-skill-filesystem'
import type { SkillCandidate, SkillLookupOptions, SkillProvider, SkillProviderControl } from '@deepseek-ai/dsh-skill'
import { resolveEnterpriseDshHome, resolveEnterpriseSkillManifestPath, resolveEnterpriseSkillRoot } from '@owndsh/platform-client'

/** 挂载唯一 OwnDsh 全局根；其他 DSH root 由官方 provider 保持在本接缝之外。 */
export function mountEnterpriseSkillProvider(ctx: Context): () => void {
  if (ctx.get('skills') === undefined) ctx.plugin(SkillRegistry)
  const dshHome = resolveEnterpriseDshHome()
  let skillsRef: SkillRegistry | undefined
  let dispose: (() => void) | undefined
  const register = (skills: SkillRegistry): void => { dispose = skills.registerProvider((control: SkillProviderControl): SkillProvider => {
    const delegate = new SkillFileSystem.FileSystemSkillProvider(ctx, control, {
      providerName: 'owndsh',
      includeDefaultRoots: false,
      dshHome,
      agentsHome: join(homedir(), '.agents'),
      customSkillDirs: [resolveEnterpriseSkillRoot({ dshHome })],
      watch: true,
    })
    const disabled = async (): Promise<Set<string>> => {
      try {
        const parsed = JSON.parse(await readFile(resolveEnterpriseSkillManifestPath({ dshHome }), 'utf8')) as { version?: unknown; skills?: Record<string, { enabled?: unknown }> }
        if (parsed.version !== 1 || parsed.skills === undefined) return new Set()
        return new Set(Object.entries(parsed.skills).filter(([, entry]) => entry?.enabled === false).map(([name]) => name))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
        throw error
      }
    }
    return {
      name: 'owndsh',
      list: async (options: SkillLookupOptions) => {
        const names = await disabled()
        const result = await delegate.list(options)
        const candidates = Array.isArray(result) ? result : result.candidates
        const filtered = candidates.filter(candidate => !names.has(candidate.name))
        return Array.isArray(result) ? filtered : { ...result, candidates: filtered }
      },
      get: async (candidate: SkillCandidate, options: SkillLookupOptions) => {
        const names = await disabled()
        if (names.has(candidate.name)) return undefined
        return delegate.get(candidate, options)
      },
    }
  }) }
  ctx.inject(['skills'], ({ skills }) => { skillsRef = skills; register(skills) })
  return () => {
    dispose?.()
    dispose = undefined
    if (skillsRef !== undefined) register(skillsRef)
  }
}
