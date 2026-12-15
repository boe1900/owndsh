import { createHash } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { PLATFORM_GRANT_KEY } from './platform-credentials.js'

export interface ProfileSelection {
  readonly key: string
  readonly origin: string
}

/** Device IDs are globally unique, including across tenants. Never derive a path from a display name. */
export function accountProfileKey(origin: string, userId: string, deviceId: string): string {
  return createHash('sha256').update(JSON.stringify([origin, userId, deviceId])).digest('hex')
}

function notifyDesktop(selection: ProfileSelection | null): void {
  if (!process.connected || !process.send) throw new Error('OwnDsh Desktop is unavailable')
  process.send({ type: 'owndsh-account-profile', selection })
}

/** A Host is either the neutral login screen or one immutable, verified account. */
export class DesktopProfile {
  private leaving = false

  constructor(
    readonly root: string,
    readonly selection: ProfileSelection | null,
    private readonly notify: (selection: ProfileSelection | null) => void = notifyDesktop,
    readonly migrateSharedHistory = false,
  ) {}

  static current(env = process.env): DesktopProfile | undefined {
    const root = env['DSH_OWNDSH_ROOT']
    if (!root) return undefined
    const key = env['DSH_OWNDSH_PROFILE']
    const origin = env['DSH_OWNDSH_ORIGIN']
    if (!isAbsolute(root) || !key || !env['DSH_HOME']
      || (key !== 'login' && (!/^[0-9a-f]{64}$/.test(key) || !origin))
      || resolve(env['DSH_HOME']) !== join(root, 'enterprise', 'accounts', key)) {
      throw new Error('OwnDsh Desktop profile mismatch')
    }
    return new DesktopProfile(root, key === 'login' ? null : { key, origin: origin! },
      notifyDesktop, env['DSH_OWNDSH_LEGACY_SESSIONS'] === 'v1')
  }

  /** Transfer only the platform grant after official authorization confirms its commit. */
  async enter(selection: ProfileSelection, credentials: CredentialProvider, current: () => boolean): Promise<void> {
    if (this.selection || this.leaving || !/^[0-9a-f]{64}$/.test(selection.key)) throw new Error('Invalid profile switch')
    const grant = await credentials.readRecord(PLATFORM_GRANT_KEY)
    if (grant?.kind !== 'grant') throw new Error('Missing platform grant')
    await credentials.deleteRecord(PLATFORM_GRANT_KEY)
    const context = new Context()
    const fiber = context.plugin(LocalCredentialProvider, {
      dshHome: join(this.root, 'enterprise', 'accounts', selection.key), watch: false,
    })
    try {
      await fiber
      if (!current()) return
      await context.credentials.modifyRecord(PLATFORM_GRANT_KEY, async () => grant)
      if (!current()) {
        await context.credentials.deleteRecord(PLATFORM_GRANT_KEY)
        return
      }
      this.notify(selection)
      this.leaving = true
    } finally {
      await fiber.dispose()
    }
  }

  verified(): void {
    if (this.selection && !this.leaving) this.notify(this.selection)
  }

  leave(): void {
    if (!this.selection || this.leaving) return
    this.notify(null)
    this.leaving = true
  }
}
