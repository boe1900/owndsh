import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { TokenResponse } from '@owndsh/contracts'
import { expect, it } from 'vitest'
import { PLATFORM_GRANT_KEY, PlatformCredentialManager } from '../src/platform-credentials.js'
import { MemoryCredentials } from './memory-credentials.js'

it.each(['server switch', 'logout'])('does not apply a pending refresh after %s', async reason => {
  const credentials = new MemoryCredentials()
  const installation = Promise.resolve({
    installationId: '11111111-1111-4111-8111-111111111111',
    name: 'Race Workstation',
    createdAt: '2026-08-18T00:00:00.000Z',
  })
  let resolveRefresh: (token: TokenResponse['data']) => void = () => {}
  let markStarted: () => void = () => {}
  const refreshResponse = new Promise<TokenResponse['data']>(resolve => { resolveRefresh = resolve })
  const started = new Promise<void>(resolve => { markStarted = resolve })
  let currentOrigin = 'https://old.example'
  const manager = new PlatformCredentialManager(
    credentials as unknown as CredentialProvider,
    installation,
    () => new Date('2026-08-18T00:00:00.000Z'),
    async () => { markStarted(); return refreshResponse },
    origin => origin === currentOrigin,
    () => {},
  )
  const token = (accessToken: string, refreshToken: string): TokenResponse['data'] => ({
    accessToken, tokenType: 'Bearer', expiresIn: 43_200, clientId: 'dsh-desktop',
    refreshToken, refreshExpiresIn: 2_592_000,
  })
  manager.stageLogin(token('old-access', `dshr_${'a'.repeat(43)}`), currentOrigin, (await installation).installationId)
  await manager.commitLogin(async grant => { await credentials.modifyRecord(PLATFORM_GRANT_KEY, async () => grant) })
  manager.clearAccess()

  const refresh = manager.refresh(new URL(currentOrigin), new AbortController().signal)
  await started
  if (reason === 'server switch') currentOrigin = 'https://new.example'
  else { manager.clearAccess(); await manager.delete() }
  resolveRefresh(token('stale-access', `dshr_${'b'.repeat(43)}`))

  await expect(refresh).resolves.toBe(false)
  expect(manager.accessToken()).toBeUndefined()
  if (reason === 'logout') expect(credentials.record).toBeUndefined()
})
