import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { accountProfileKey, DesktopProfile, type ProfileSelection } from '../src/desktop-profile.js'
import { EnterprisePlatformService } from '../src/platform-service.js'
import { PLATFORM_GRANT_KEY } from '../src/platform-credentials.js'

const origin = 'https://platform.example'
const host = { register: () => () => {} }
const roots: string[] = []
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function workstation() {
  const root = await mkdtemp(join(tmpdir(), 'owndsh-test-'))
  roots.push(root)
  const installations = new Set<string>()
  const enrollments: Array<string | null> = []
  const changes: Array<ProfileSelection | null> = []
  const grants = new Map<string, string>()
  const envelope = (data: unknown) => Response.json({ data, requestId: 'req_' + '0'.repeat(26) })
  let owner = '1'
  let wrongIdentity = false
  let revoked = false
  let installationId = ''
  const open = async (selection: ProfileSelection | null) => {
    changes.length = 0
    const home = join(root, 'enterprise', 'accounts', selection?.key ?? 'login')
    const ctx = new Context()
    ctx.reflect.provide('webServer', host)
    await ctx.plugin(LocalCredentialProvider, { dshHome: home, watch: false })
    new AuthorizationService(ctx)
    const service = new EnterprisePlatformService(ctx, {
      harnessVersion: '0.3.0-rc.2', bundleVersion: '0.1.0', dshHome: home,
      ...(selection ? {} : { baseUrl: origin }),
    }, {
      desktopProfile: new DesktopProfile(root, selection, change => changes.push(change)),
      openBrowser: async raw => {
        const url = new URL(raw)
        const callback = new URL(url.searchParams.get('redirect_uri')!)
        callback.searchParams.set('code', 'c'.repeat(43))
        callback.searchParams.set('state', url.searchParams.get('state')!)
        await fetch(callback, { redirect: 'manual' })
      },
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname
        const body = JSON.parse(String(init?.body ?? '{}'))
        if (path.endsWith('/token')) {
          installationId = body.installationId
          installations.add(installationId)
          if (body.grantType === 'refresh_token' && grants.get(body.refreshToken) !== owner) throw Error('wrong grant')
          const refreshToken = 'dshr_' + randomBytes(32).toString('base64url')
          grants.set(refreshToken, owner)
          return envelope({ accessToken: 'desktop-platform-token-' + owner, refreshToken, refreshExpiresIn: 86400,
            tokenType: 'Bearer', expiresIn: 43200, clientId: 'dsh-desktop' })
        }
        const headers = new Headers(init?.headers)
        if (headers.get('authorization') !== 'Bearer desktop-platform-token-' + owner) throw Error('wrong token')
        if (path.endsWith('/enroll')) {
          enrollments.push(headers.get('X-OwnDsh-Account-Profile'))
          return envelope({ ...body, id: '9' + owner, userId: owner, username: 'same', displayName: 'same',
            desiredRevision: 1, pluginInventoryDigest: null, pendingSessionEvents: 0, lastSuccessfulSyncAt: null,
            status: revoked ? 'REVOKED' : 'ACTIVE', lastSeenAt: null, revokedAt: null, revision: 1 })
        }
        if (path.endsWith('/logout')) return envelope({ loggedOut: true })
        if (!path.endsWith('/bootstrap')) throw Error('unexpected path')
        return envelope({
          revision: 1,
          user: { id: wrongIdentity ? '99' : owner, username: 'same', displayName: 'same', departmentId: null },
          device: { id: '9' + owner, installationId, status: 'ACTIVE' },
          models: [], quotas: [], plugins: { revision: 1, assignments: [] },
          skills: { revision: 1, skills: [] },
          sessionPolicy: { enabled: true, retentionDays: 30, maxBatchBytes: 10000 },
        })
      },
    })
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      await service.dispose()
      await ctx.fiber.dispose()
    }
    cleanups.push(close)
    await service.refresh()
    return { service, close, credentials: ctx.credentials }
  }
  async function login(id: string) {
    owner = id
    const { service, credentials, close } = await open(null)
    expect(service.status().state).toBe('SIGNED_OUT')
    await service.startLogin()
    await vi.waitFor(() => expect(changes, JSON.stringify(service.status())).toHaveLength(1))
    expect(service.bootstrap()).toBeUndefined()
    expect(service.status().state).not.toBe('READY')
    expect(await credentials.readRecord(PLATFORM_GRANT_KEY)).toBeUndefined()
    await close()
    return changes[0]!
  }
  return { open, login, installations, changes, enrollments,
    mismatch: () => { wrongIdentity = true }, revoke: () => { revoked = true } }
}

it('uses the official grant store for A → restart → logout → B → logout → A on one installation', async () => {
  const pc = await workstation()
  const profiles = []
  for (const owner of ['1', '2', '1']) {
    const target = await pc.login(owner)
    profiles.push(target)
    const first = await pc.open(target)
    expect(first.service.status()).toMatchObject({ state: 'READY', user: { id: owner } })
    expect(pc.changes).toEqual([target])
    await first.close()
    const second = await pc.open(target)
    expect(second.service.bootstrap()?.user.id).toEqual(owner)
    await expect(second.service.startLogin()).rejects.toMatchObject({ code: 'ENT_AUTH_REQUIRED' })
    await second.service.logout()
    expect(await second.credentials.readRecord(PLATFORM_GRANT_KEY)).toBeUndefined()
    expect(pc.changes).toEqual([target, null])
    await second.close()
  }
  expect(profiles[0]).toEqual(profiles[2])
  expect(profiles[1]).not.toEqual(profiles[0])
  expect(pc.installations.size).toBe(1)
  expect(pc.enrollments).toEqual(['v1', 'v1', 'v1'])
})

it('refuses a restored account mismatch without publishing a bootstrap or unlocking the renderer', async () => {
  const pc = await workstation()
  const profile = await pc.login('1')
  pc.mismatch()
  const { service } = await pc.open(profile)
  expect(service.status().state).toBe('AUTH_EXPIRED')
  expect(service.bootstrap()).toBeUndefined()
  expect(pc.changes).toEqual([null])
})

it('rejects a revoked account without switching or generating a replacement installation', async () => {
  const pc = await workstation()
  pc.revoke()
  const { service } = await pc.open(null)
  await service.startLogin()
  await vi.waitFor(() => expect(service.status().state).toBe('DEVICE_REVOKED'))
  expect(pc.changes).toEqual([])
  expect(pc.installations.size).toBe(1)
})

it('separates servers and device records with the same user id', () => {
  const key = accountProfileKey(origin, '1', '1')
  expect(accountProfileKey(origin + '.org', '1', '1')).not.toBe(key)
  expect(accountProfileKey(origin, '1', '2')).not.toBe(key)
})

it('never routes a login whose bootstrap disagrees with the enrolled owner', async () => {
  const pc = await workstation()
  pc.mismatch()
  const { service, credentials } = await pc.open(null)
  await service.startLogin()
  await vi.waitFor(() => expect(service.status().state).toBe('FAILED'))
  expect(await credentials.readRecord(PLATFORM_GRANT_KEY)).toBeUndefined()
  expect(pc.changes).toEqual([])
})
