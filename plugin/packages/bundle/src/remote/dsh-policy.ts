import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { z } from 'zod'

export interface WorkspaceCatalog {
  list(): readonly { readonly id: string; readonly path: string; readonly sessionIds: readonly string[] }[]
}
const filePayload = z.object({ args: z.object({ workspaceFileScopeId: z.string().min(1), path: z.string().max(8192),
  options: z.object({ baseFile: z.string().optional() }).passthrough().optional() }).passthrough() }).passthrough()

export async function authorizeFilePayload(catalog: WorkspaceCatalog, payload: unknown): Promise<void> {
  const { args } = filePayload.parse(payload)
  const workspace = catalog.list().find(value => value.sessionIds.includes(args.workspaceFileScopeId))
  if (!workspace) throw new Error('ENT_REMOTE_DENIED')
  let path = args.path
  if (args.options?.baseFile !== undefined) {
    const base = await containPath(workspace.path, args.options.baseFile)
    const relativePath = path.replaceAll('\\', '/')
    if (relativePath.startsWith('/') || /^[a-z][a-z\d+.-]*:/iu.test(relativePath)) throw new Error('ENT_REMOTE_DENIED')
    path = resolve(dirname(base), relativePath)
  }
  await containPath(workspace.path, path)
}
const searchPayload = z.object({ args: z.object({
  workspaceFileScopeId: z.string().min(1),
  request: z.object({ query: z.string().trim().min(1).max(8192), excludedPaths: z.array(z.string().max(8192)).max(512),
    includeHidden: z.boolean(), respectGitignore: z.boolean() }).strict(),
}).strict() }).passthrough()

/** 搜索没有调用方路径：官方服务仅在已授权会话的 workspace root 执行 rg。 */
export async function authorizeSearchPayload(catalog: WorkspaceCatalog, payload: unknown): Promise<void> {
  const { args } = searchPayload.parse(payload)
  const workspace = catalog.list().find(value => value.sessionIds.includes(args.workspaceFileScopeId))
  if (!workspace) throw new Error('ENT_REMOTE_DENIED')
  await containPath(workspace.path, '.')
}
export function authorizeOfficePayload(catalog: WorkspaceCatalog, payload: unknown): Promise<void> {
  const { args } = filePayload.parse(payload)
  return authorizeFilePayload(catalog, { args: { workspaceFileScopeId: args.workspaceFileScopeId, path: args.path } })
}
export async function authorizeMedia(catalog: WorkspaceCatalog, path: string): Promise<void> {
  if (!isAbsolute(path) || path.includes('\0')) throw new Error('ENT_REMOTE_DENIED')
  const target = await realpath(path)
  for (const workspace of catalog.list()) {
    if (contained(await realpath(workspace.path), target)) return
  }
  throw new Error('ENT_REMOTE_DENIED')
}
async function containPath(root: string, path: string): Promise<string> {
  if (path.includes('\0')) throw new Error('ENT_REMOTE_DENIED')
  const target = await realpath(isAbsolute(path) ? path : `${root}${sep}${path}`)
  if (!contained(await realpath(root), target)) throw new Error('ENT_REMOTE_DENIED')
  return target
}
function contained(root: string, target: string): boolean {
  const part = relative(root, target)
  return part === '' || !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`)
}
export { DSH_STREAM_ENDPOINTS, DSH_UNARY_ENDPOINTS } from './dsh-endpoints.js'
export { dshPath } from '@owndsh/remote-core'
