import { Context } from '@deepseek-ai/cordis'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { link, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { accountProfileKey } from './desktop-profile.js'
import type { InstallationRecord } from './installation.js'
import type { PlatformCredentialManager } from './platform-credentials.js'
import { EnterprisePlatformError, zBootstrapResponse } from './types.js'

/**
 * Before issuing a new grant (which would revoke the old one), ask the original
 * server who owned the shared installation. Never infer that from the next login.
 * The legacy provider rotates only its own grant. No grant crosses into a profile.
 */
export async function rememberLegacyOwner(
  root: string,
  installation: InstallationRecord,
  origin: URL,
  signal: AbortSignal,
  credentialsFor: (provider: CredentialProvider) => PlatformCredentialManager,
  bootstrap: (accessToken: string) => Promise<unknown>,
): Promise<void> {
  const directory = join(root, 'enterprise', 'accounts')
  const marker = join(directory, 'legacy-owner-v1.json')
  if (lstatSync(marker, { throwIfNoEntry: false })) return
  if (!lstatSync(join(root, 'sessions'), { throwIfNoEntry: false })?.isDirectory()) return
  const store = lstatSync(join(root, '.credentials.yaml'), { throwIfNoEntry: false })
  if (!store?.isFile() || store.nlink !== 1) return
  const before = Date.now()
  const context = new Context()
  const fiber = context.plugin(LocalCredentialProvider, { dshHome: root, watch: false })
  try {
    await fiber
    const legacy = credentialsFor(context.credentials)
    try {
      if (!await legacy.refresh(origin, signal)) return
      const token = legacy.accessToken()
      if (!token) return
      const snapshot = zBootstrapResponse.parse(await bootstrap(token)).data
      signal.throwIfAborted()
      if (snapshot.device.installationId !== installation.installationId) return
      const key = accountProfileKey(origin.origin, snapshot.user.id, snapshot.device.id)
      const proof = { key, installationId: installation.installationId, before }
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const temporary = join(directory, randomUUID() + '.tmp')
      try {
        await writeFile(temporary, JSON.stringify(proof), { flag: 'wx', mode: 0o600 })
        await link(temporary, marker)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      } finally {
        await rm(temporary, { force: true })
      }
    } finally {
      legacy.clearAccess()
    }
  } catch (error) {
    // An expired account must not block a fresh login. A transient failure must
    // be retried before exchanging a new code, otherwise proof would be lost.
    if (error instanceof EnterprisePlatformError &&
        ['ENT_AUTH_REQUIRED', 'ENT_AUTH_SESSION_EXPIRED', 'ENT_DEVICE_REVOKED'].includes(error.code)) return
    throw error
  } finally {
    await fiber.dispose()
  }
}
