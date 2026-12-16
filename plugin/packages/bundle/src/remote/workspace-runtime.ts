import { nodeNoise } from './node-noise.js'
import type { LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { createHash } from 'node:crypto'
import { credentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { decodeKey, encodeKey, generateNoiseKeyPair, type NoiseKeyPair } from '@owndsh/remote-core'
import { remoteWebSocketUrl, zOwnRemoteTicketResponse, zRemoteDeviceListResponse, type RemoteControlFrame, type RemoteDevice, type RemoteTicketRequest } from '@owndsh/contracts'
import type { EnterprisePlatformService } from '@owndsh/platform-client'
import { z } from 'zod'
import { DSH_CARRIER_VERSION, openDshCarrier, type DshCarrierContext } from './dsh-carrier.js'
import { RemoteServerConnection, type RemoteSocketFactory } from './server-connection.js'
import { createIsolatedPeerFactory } from './peer-proxy.js'
import { createNodeRemoteSocketFactory } from './node-socket-factory.js'
import { SecureDshLink, remoteFrameId, type RemoteDshLink } from './secure-link.js'
export type { RemoteDshLink } from './secure-link.js'
export type { RemoteDshMux } from './dsh-carrier.js'

type RemotePlatform = Pick<EnterprisePlatformService, 'status' | 'subscribe' | 'remoteSession' | 'request' | 'markDeviceRevoked'> & {
  bootstrap(): { readonly user: { readonly id: string } } | undefined
}
// The platform exposes its wire code separately from the diagnostic message.
function dialError(error: unknown): unknown {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string' && /^ENT_[A-Z0-9_]+$/.test(error.code)) {
    return new Error(error.code, { cause: error })
  }
  return error
}

export interface RemoteWorkspaceContext extends DshCarrierContext { readonly launchEnvironment?: LaunchEnvironmentSnapshot; readonly credentials: Pick<CredentialProvider, 'modifyRecord'> }
export interface RemoteWorkspaceRuntime {
  start(): void
  setHostEnabled(enabled: boolean): void
  dispose(): void
  devices(signal?: AbortSignal): Promise<readonly RemoteDevice[]>
  connect(deviceId: string, signal?: AbortSignal, expectedHostKey?: string, relayOnly?: boolean): Promise<RemoteDshLink>
}
const keyRecord = z.object({ version: z.literal(1), secretKey: z.string(), publicKey: z.string() }).strict()

export async function persistedHostKey(credentials: Pick<CredentialProvider, 'modifyRecord'>, owner: {
  readonly platformUrl: string; readonly userId: string; readonly installationId: string; readonly deviceId: string
}): Promise<NoiseKeyPair> {
  const target = createHash('sha256').update(JSON.stringify([owner.platformUrl, owner.userId, owner.installationId, owner.deviceId])).digest('hex')
  const key = credentialKey('owndsh-remote', `host-${target}`)
  let result: NoiseKeyPair | undefined
  await credentials.modifyRecord(key, async current => {
    if (current !== undefined) {
      if (current.kind !== 'grant') throw new Error('ENT_REMOTE_KEY_RECORD')
      const record = keyRecord.parse(current.payload)
      result = generateNoiseKeyPair(decodeKey(record.secretKey))
      if (encodeKey(result.publicKey) !== record.publicKey) throw new Error('ENT_REMOTE_KEY_RECORD')
      return current
    }
    result = generateNoiseKeyPair()
    return { kind: 'grant', payload: { version: 1, secretKey: encodeKey(result.secretKey), publicKey: encodeKey(result.publicKey) } }
  })
  if (!result) throw new Error('ENT_REMOTE_KEY_RECORD')
  return result
}

export function createRemoteWorkspaceRuntime(ctx: RemoteWorkspaceContext, platform: RemotePlatform, supportsSubprocess = true): RemoteWorkspaceRuntime {
  return new WorkspaceRuntime(ctx, platform, createNodeRemoteSocketFactory(ctx.launchEnvironment), supportsSubprocess)
}

export class WorkspaceRuntime implements RemoteWorkspaceRuntime {
  private hostEnabled = false
  private hostGeneration = 0
  private hostLifetime = new AbortController()
  private rejectedSession: string | undefined
  private hostKey: NoiseKeyPair | undefined
  private connecting = 0
  private started = false
  private disposed = false
  private generation = 0
  private lifetime = new AbortController()
  private unsubscribe: (() => void) | undefined
  private presence: RemoteServerConnection | undefined
  private incoming: SecureDshLink | undefined
  private readonly outgoing = new Set<SecureDshLink>()
  private presenceOpening = false
  private retry: ReturnType<typeof setTimeout> | undefined
  private heartbeat: ReturnType<typeof setInterval> | undefined
  private failures = 0

  constructor(private readonly ctx: RemoteWorkspaceContext, private readonly platform: RemotePlatform, private readonly factory: RemoteSocketFactory, private readonly supportsSubprocess = true) {}

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.unsubscribe = this.platform.subscribe(() => this.reconcile())
    this.reconcile()
  }
  setHostEnabled(enabled: boolean): void {
    if (this.disposed || this.hostEnabled === enabled) return
    this.hostEnabled = enabled
    if (enabled && this.started) this.reconcile()
    else if (!enabled) this.stopHost()
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribe?.()
    this.stop()
  }
  async devices(signal?: AbortSignal): Promise<readonly RemoteDevice[]> {
    const generation = this.generation
    const combined = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])])
    const devices: RemoteDevice[] = []
    const cursors = new Set<string>()
    let cursor: string | null = null
    for (let index = 0; index < 5; index++) {
      const query = new URLSearchParams({ limit: '100', ...(cursor === null ? {} : { cursor }) })
      const response = await this.platform.request(`/enterprise/api/v1/remote/devices?${query}`, { signal: combined })
      const { data } = zRemoteDeviceListResponse.parse(await response.json())
      combined.throwIfAborted()
      if (generation !== this.generation || this.disposed) throw new Error('ENT_REMOTE_CLOSED')
      devices.push(...data.items.map(({ transports, ...device }) => ({ ...device, ...(transports === undefined ? {} : { transports }) })))
      if (devices.length > 500) throw new Error('ENT_REMOTE_LIMIT')
      if (!data.page.hasMore) return devices
      cursor = data.page.nextCursor
      if (cursor === null || cursors.has(cursor)) throw new Error('ENT_REMOTE_PROTOCOL')
      cursors.add(cursor)
    }
    throw new Error('ENT_REMOTE_LIMIT')
  }
  async connect(deviceId: string, signal?: AbortSignal, expectedHostKey?: string, relayOnly?: boolean): Promise<RemoteDshLink> {
    if (!/^[1-9][0-9]{0,18}$/.test(deviceId) || this.disposed) throw new Error('ENT_REMOTE_DENIED')
    if (this.outgoing.size + this.connecting >= 8) throw new Error('ENT_REMOTE_LIMIT')
    const generation = this.generation
    const combined = AbortSignal.any([this.lifetime.signal, ...(signal ? [signal] : [])])
    const session = await this.platform.remoteSession(combined).catch(error => { throw dialError(error) })
    combined.throwIfAborted()
    const userId = this.platform.bootstrap()?.user.id
    if (!userId) throw new Error('ENT_AUTH_REQUIRED')
    if (session.deviceId === deviceId) throw new Error('ENT_REMOTE_DENIED')
    this.connecting++
    const localKey = generateNoiseKeyPair()
    const controllerId = remoteFrameId('ctl')
    const controllerPublicKey = encodeKey(localKey.publicKey)
    let link: SecureDshLink | undefined
    const createControl = (current: typeof session, signal: AbortSignal) => {
      signal.throwIfAborted()
      if (this.platform.bootstrap()?.user.id !== userId || session.platformUrl !== current.platformUrl ||
          session.deviceId !== current.deviceId || session.installationId !== current.installationId) throw new Error('ENT_REMOTE_IDENTITY_CHANGED')
      let serverOffset = 0
      const connection = new RemoteServerConnection({
        onFrame: frame => {
          if (frame.type === 'hello.ack') serverOffset = (frame.payload.serverTime ?? Date.now()) - Date.now()
          link?.control(frame, connection)
        },
        onRelay: frame => link?.relay(frame, connection),
        onState: (state, cause) => { if (state === 'CLOSED' || state === 'REVOKED') link?.socketClosed(connection, cause) },
        onDeviceRevoked: () => this.platform.markDeviceRevoked(),
      })
      const close = () => connection.close()
      const open = async (initialRequest?: () => ReturnType<SecureDshLink['request']>) => {
        try {
          await connection.connect(remoteWebSocketUrl(current.platformUrl), current.accessToken, this.factory, signal, {
            role: 'controller', deviceId: controllerId, publicKey: controllerPublicKey, capabilities: ['remote.connect', 'host.describe'],
          }, initialRequest)
          signal.throwIfAborted()
          if (this.platform.bootstrap()?.user.id !== userId) throw new Error('ENT_REMOTE_IDENTITY_CHANGED')
        } catch (error) { close(); throw error }
      }
      return { connection, serverNow: () => Date.now() + serverOffset, close, open }
    }
    let original: ReturnType<typeof createControl> | undefined
    const abort = () => { link?.close(); original?.close() }
    combined.addEventListener('abort', abort, { once: true })
    try {
      const request: RemoteTicketRequest = { controllerDeviceId: controllerId, controllerPublicKey, requestedCapabilities: ['remote.connect', 'host.describe'], clientVersion: DSH_CARRIER_VERSION }
      const response = await this.platform.request(`/enterprise/api/v1/remote/devices/${deviceId}/ticket`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify(request), signal: combined,
      })
      const ticket = zOwnRemoteTicketResponse.parse(await response.json()).data
      combined.throwIfAborted()
      if (generation !== this.generation || ticket.deviceId !== deviceId) throw new Error('ENT_REMOTE_CLOSED')
      if (expectedHostKey !== undefined && ticket.hostPublicKey !== expectedHostKey) throw new Error('ENT_REMOTE_DENIED')
      decodeKey(ticket.hostPublicKey)
      original = createControl(session, combined)
      combined.throwIfAborted()
      const { connection, serverNow, close } = original
      link = new SecureDshLink({ acceleration: nodeNoise, role: 'controller', linkId: ticket.linkId, hostDeviceId: deviceId,
        createPeer: createIsolatedPeerFactory(ticket.iceServers, undefined, this.supportsSubprocess), deferDirect: relayOnly === true,
        controllerId, hostPublicKey: ticket.hostPublicKey, controllerPublicKey, localKey, connection,
        serverNow, closeControl: close,
        reconnectControl: async reconnectSignal => {
          const signal = AbortSignal.any([combined, reconnectSignal])
          const next = await this.platform.remoteSession(signal).catch(error => { throw dialError(error) })
          const replacement = createControl(next, signal)
          await replacement.open()
          return replacement
        },
        closed: () => { if (link) this.outgoing.delete(link); combined.removeEventListener('abort', abort); close() },
      })
      localKey.secretKey.fill(0)
      this.outgoing.add(link)
      const initial = link
      await original.open(() => initial.request(ticket.ticket))
      return await link.ready.promise
    } catch (error) { abort(); combined.removeEventListener('abort', abort); throw dialError(error) }
    finally { this.connecting--; localKey.secretKey.fill(0) }
  }

  private reconcile(): void {
    if (this.disposed) return
    const status = this.platform.status().state
    if (status === 'READY' || status === 'REFRESHING') void this.openPresence()
    else this.stop()
  }
  private stop(): void {
    this.generation++
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.stopHost()
    for (const link of this.outgoing) link.close()
  }
  private stopHost(): void {
    this.hostGeneration++
    this.hostLifetime.abort()
    this.hostLifetime = new AbortController()
    if (this.retry) clearTimeout(this.retry)
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.retry = undefined; this.heartbeat = undefined
    this.failures = 0
    this.rejectedSession = undefined
    const presence = this.presence
    this.presence = undefined
    this.incoming?.close(); this.incoming = undefined
    this.hostKey?.secretKey.fill(0); this.hostKey = undefined
    if (presence?.currentState() === 'READY') presence.sendPresence('READY', ['remote.connect', 'host.describe'], false)
    presence?.close()
  }

  private canOpenHost(): boolean {
    if (!this.hostEnabled || this.disposed || this.retry) return false
    const state = this.platform.status().state
    return state === 'READY' || (state === 'REFRESHING' && this.platform.bootstrap() !== undefined)
  }
  private scheduleRetry(): void {
    if (!this.canOpenHost()) return
    const ceiling = Math.min(30_000, 1000 * 2 ** Math.min(this.failures++, 5))
    const delay = Math.floor(ceiling * (0.5 + 0.5 * Math.random()))
    this.retry = setTimeout(() => { this.retry = undefined; void this.openPresence() }, delay)
    this.retry.unref?.()
  }
  private async openPresence(): Promise<void> {
    if (this.presence || this.presenceOpening || !this.canOpenHost()) return
    this.presenceOpening = true
    const generation = this.hostGeneration
    const signal = AbortSignal.any([this.lifetime.signal, this.hostLifetime.signal])
    let key: NoiseKeyPair | undefined
    try {
      const session = await this.platform.remoteSession(signal)
      signal.throwIfAborted()
      // 4003 也用于会话过期。只在平台提供新会话后拨号，明确的设备撤销由平台处理。
      const sessionId = createHash('sha256').update(session.accessToken).digest('hex')
      if (this.rejectedSession === sessionId) return
      this.rejectedSession = undefined
      const userId = this.platform.bootstrap()?.user.id
      if (!userId) throw new Error('ENT_AUTH_REQUIRED')
      key = await persistedHostKey(this.ctx.credentials, { ...session, userId })
      signal.throwIfAborted()
      if (generation !== this.hostGeneration) return
      const hostKey = key
      const publicKey = encodeKey(key.publicKey)
      if (this.incoming && (this.incoming.deviceId !== session.deviceId || this.incoming.hostPublicKey !== publicKey)) {
        this.incoming.close(false, 'ENT_REMOTE_IDENTITY_CHANGED')
      }
      this.hostKey = key
      let serverOffset = 0
      const serverNow = () => Date.now() + serverOffset
      const connection = new RemoteServerConnection({
        onFrame: frame => {
          if (this.presence !== connection) return
          if (frame.type === 'hello.ack') {
            serverOffset = (frame.payload.serverTime ?? Date.now()) - Date.now()
            this.incoming?.hostReconnected(connection, serverNow)
          } else if (frame.type === 'connect.request') this.accept(frame, connection, hostKey, session.deviceId, publicKey, serverNow)
          else if (frame.type === 'connection.resume' && this.incoming?.linkId !== frame.payload.linkId) {
            connection.send({ v: 1, type: 'connect.reject', id: remoteFrameId(), ts: Date.now(),
              payload: { linkId: frame.payload.linkId, code: 'ENT_REMOTE_UNAVAILABLE' } })
          } else this.incoming?.control(frame, connection)
        },
        onRelay: frame => { if (this.presence === connection) this.incoming?.relay(frame, connection) },
        onState: (state, cause) => {
          if (this.presence !== connection || state !== 'CLOSED' && state !== 'REVOKED') return
          this.presence = undefined
          hostKey.secretKey.fill(0)
          this.incoming?.socketClosed(connection, cause)
          if (this.heartbeat) clearInterval(this.heartbeat)
          this.heartbeat = undefined
          if (state === 'CLOSED') this.scheduleRetry()
        },
        onSessionRejected: () => {
          if (this.presence !== connection) return
          this.rejectedSession = sessionId
          this.incoming?.close(false, 'ENT_AUTH_REQUIRED')
        },
        onDeviceRevoked: () => this.platform.markDeviceRevoked(),
      })
      this.presence = connection
      await connection.connect(remoteWebSocketUrl(session.platformUrl), session.accessToken, this.factory, signal, {
        deviceId: session.deviceId, publicKey, capabilities: ['remote.connect', 'host.describe'],
      })
      if (generation !== this.hostGeneration || this.presence !== connection) { connection.close(); return }
      const heartbeat = () => connection.sendPresence(
        this.platform.status().state === 'REFRESHING' ? 'REFRESHING' : 'READY', ['remote.connect', 'host.describe'], true,
      )
      heartbeat()
      if (this.presence !== connection) return
      this.heartbeat = setInterval(() => {
        // 短暂收到 hello.ack 后立刻断开的连接仍需退避。
        try { heartbeat(); this.failures = 0 } catch { connection.close() }
      }, 25_000)
      this.heartbeat.unref?.()
    } catch (error) {
      key?.secretKey.fill(0)
      if (generation === this.hostGeneration) {
        const failure = dialError(error)
        if (!(failure instanceof Error && ['ENT_REMOTE_TIMEOUT', 'ENT_REMOTE_NETWORK', 'ENT_PLATFORM_UNAVAILABLE', 'ENT_REMOTE_UNAVAILABLE'].includes(failure.message))) {
          this.incoming?.close(false)
        }
        this.presence?.close(); this.presence = undefined; this.scheduleRetry()
      }
    } finally { this.presenceOpening = false; if (generation !== this.hostGeneration && !this.disposed) this.reconcile() }
  }
  private accept(frame: Extract<RemoteControlFrame, { type: 'connect.request' }>, connection: RemoteServerConnection,
    key: NoiseKeyPair, deviceId: string, publicKey: string, serverNow: () => number): void {
    const reject = (code: 'ENT_REMOTE_BUSY' | 'ENT_PERMISSION_DENIED') => connection.send({ v: 1, type: 'connect.reject', id: remoteFrameId(), ts: Date.now(), payload: { linkId: frame.payload.linkId, code } })
    if (this.incoming) { reject('ENT_REMOTE_BUSY'); return }
    if (frame.payload.deviceId !== deviceId || frame.payload.hostPublicKey !== publicKey || !frame.payload.controllerPublicKey) { reject('ENT_PERMISSION_DENIED'); return }
    try {
      const link = new SecureDshLink({ acceleration: nodeNoise, role: 'host', linkId: frame.payload.linkId, hostDeviceId: deviceId,
        createPeer: createIsolatedPeerFactory(frame.payload.iceServers, undefined, this.supportsSubprocess),
        controllerId: frame.payload.controllerId, controllerPublicKey: frame.payload.controllerPublicKey,
        hostPublicKey: publicKey, localKey: key, connection, serverNow,
        openCarrier: signal => openDshCarrier(this.ctx, signal),
        closed: () => { if (this.incoming === link) this.incoming = undefined },
      })
      this.incoming = link
      link.control(frame, connection)
    } catch { reject('ENT_PERMISSION_DENIED') }
  }
}
