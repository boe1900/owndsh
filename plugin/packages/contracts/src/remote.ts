import { z } from 'zod'

export const REMOTE_PROTOCOL_VERSION = 1 as const
// SHA-256 of contracts/remote/wire.txt, shared with RemoteProtocol.java.
export const remoteProtocolSha256 = 'b1a5da44c69f597683a08a0d17969308dd874aad6cfa7f00cc5448a478005415'
export const REMOTE_CAPABILITIES = ['remote.connect', 'host.describe'] as const
export const REMOTE_TRANSPORTS = ['lan', 'p2p', 'turn', 'relay'] as const
export type RemoteCapability = (typeof REMOTE_CAPABILITIES)[number]
export type RemoteTransport = (typeof REMOTE_TRANSPORTS)[number]
export type RemoteRole = 'host' | 'controller'

const remoteId = z.string().regex(/^rf_[0-9A-HJKMNP-TV-Z]{26}$/)
const linkId = z.string().regex(/^rln_[0-9A-HJKMNP-TV-Z]{26}$/)
const deviceId = z.string().regex(/^[1-9][0-9]{0,18}$/)
const controllerId = z.string().regex(/^ctl_[0-9A-HJKMNP-TV-Z]{26}$/)
const bindingId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
const leaseId = z.string().min(16).max(128)
const peerId = z.union([deviceId, controllerId])
const capability = z.enum(REMOTE_CAPABILITIES)

const base = { v: z.literal(REMOTE_PROTOCOL_VERSION), id: remoteId, ts: z.number().int().nonnegative() }
const payload = z.record(z.string(), z.unknown())

export const zRemoteControlFrame = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('hello'), payload: z.object({ role: z.enum(['host', 'controller']), deviceId: peerId, capabilities: z.array(capability).max(8), protocolSha256: z.string().regex(/^[0-9a-f]{64}$/), publicKey: z.string().optional() }).strict() }).strict(),
  z.object({ ...base, type: z.literal('hello.ack'), payload: z.object({ peerRole: z.enum(['host', 'controller']), relayOnly: z.boolean(), splitRelay: z.boolean().optional(), protocolSha256: z.string().regex(/^[0-9a-f]{64}$/), serverTime: z.number().int().nonnegative().optional() }).strict() }).strict(),
  z.object({ ...base, type: z.literal('relay.attach'), payload: z.object({ deviceId, linkId, bindingId, role: z.enum(['host', 'controller']), protocolSha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict() }).strict(),
  z.object({ ...base, type: z.literal('relay.ready'), payload: z.object({ linkId, leaseId, expiresAt: z.number().int().nonnegative() }).strict() }).strict(),
  z.object({ ...base, type: z.literal('presence.update'), payload: z.object({ state: z.enum(['READY', 'REFRESHING', 'SIGNED_OUT', 'REVOKED']), remoteEnabled: z.boolean(), capabilities: z.array(capability).max(8), lastSeenAt: z.number().int().nonnegative() }).strict() }).strict(),
  z.object({ ...base, type: z.literal('connect.request'), payload: z.object({ linkId, deviceId, controllerId, splitRelay: z.literal(true).optional(), bindingId: bindingId.optional(), handshake: z.string().regex(/^[A-Za-z0-9+/]{128}$/), ticket: z.string().min(32).max(512), controllerPublicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(), hostPublicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(), iceServers: z.array(z.object({ urls: z.union([z.string().url(), z.array(z.string().url()).min(1).max(8)]), username: z.string().max(256).optional(), credential: z.string().max(512).optional() }).strict()).max(8) }).strict() }).strict(),
  z.object({ ...base, type: z.literal('connect.accept'), payload: z.object({ linkId, bindingId: bindingId.optional(), handshake: z.string().regex(/^[A-Za-z0-9+/]{64}$/), expiresAt: z.number().int().nonnegative() }).strict() }).strict(),
  z.object({ ...base, type: z.literal('connect.reject'), payload: z.object({ linkId, code: z.enum(['ENT_AUTH_REQUIRED', 'ENT_DEVICE_REVOKED', 'ENT_PERMISSION_DENIED', 'ENT_REMOTE_BUSY', 'ENT_REMOTE_UNAVAILABLE']) }).strict() }).strict(),
  z.object({ ...base, type: z.enum(['connection.lease.acquire', 'connection.lease.renew', 'connection.lease.release']), payload: z.object({ linkId, leaseId, expiresAt: z.number().int().nonnegative().optional() }).strict() }).strict(),
  z.object({ ...base, type: z.literal('connection.resume'), payload: z.object({ linkId, leaseId, deviceId, controllerId }).strict() }).strict(),
  z.object({ ...base, type: z.literal('connection.resume.accept'), payload: z.object({ linkId, leaseId }).strict() }).strict(),
  z.object({ ...base, type: z.literal('connection.resumed'), payload: z.object({ linkId, leaseId, nextLeaseId: leaseId, expiresAt: z.number().int().nonnegative() }).strict() }).strict(),
  z.object({ ...base, type: z.literal('error'), payload: z.object({ code: z.string().regex(/^ENT_[A-Z0-9_]+$/), message: z.string().min(1).max(500), retryable: z.boolean().optional() }).strict() }).strict(),
])

const closeRelay = z.object({
  v: z.literal(REMOTE_PROTOCOL_VERSION), kind: z.literal('close'), linkId,
  seq: z.number().int().nonnegative(), code: z.string().trim().min(1).max(64),
}).strict()

const relayData = z.object({
  v: z.literal(REMOTE_PROTOCOL_VERSION), kind: z.literal('data'), linkId,
  seq: z.number().int().nonnegative(),
  payload: z.custom<Uint8Array>(value => value instanceof Uint8Array).refine(bytes => bytes.length >= 17 && bytes.length <= 65_536),
}).strict()

export const zRemoteRelayFrame = z.discriminatedUnion('kind', [closeRelay, relayData])

// Binary header: two format bytes, ASCII link id, then a big-endian sequence number.
const HEADER_BYTES = 40
let encoder: TextEncoder | undefined
let decoder: TextDecoder | undefined
export function encodeRemoteRelayFrame(frame: RemoteRelayFrame): string | Uint8Array<ArrayBuffer> {
  if (frame.kind === 'close') return JSON.stringify(closeRelay.parse(frame))
  const { linkId, seq, payload } = relayData.parse(frame)
  const bytes = new Uint8Array(HEADER_BYTES + payload.length)
  bytes[0] = 0x4f
  bytes[1] = 2
  encoder ??= new TextEncoder()
  encoder.encodeInto(linkId, bytes.subarray(2, 32))
  new DataView(bytes.buffer).setBigUint64(32, BigInt(seq))
  bytes.set(payload, HEADER_BYTES)
  return bytes
}

export function parseRemoteRelayFrame(value: unknown): RemoteRelayFrame {
  if (!(value instanceof Uint8Array)) return closeRelay.parse(value)
  if (value.length < HEADER_BYTES + 17 || value.length > HEADER_BYTES + 65_536
    || value[0] !== 0x4f || value[1] !== 2) throw new Error('ENT_REMOTE_PROTOCOL')
  const header = new DataView(value.buffer, value.byteOffset, HEADER_BYTES)
  decoder ??= new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  return relayData.parse({
    v: REMOTE_PROTOCOL_VERSION, kind: 'data',
    linkId: decoder.decode(value.subarray(2, 32)), seq: Number(header.getBigUint64(32)),
    payload: value.subarray(HEADER_BYTES),
  })
}

export const zRemoteRpcEnvelope = z.object({
  v: z.literal(REMOTE_PROTOCOL_VERSION),
  kind: z.enum(['request', 'response', 'error', 'cancel']),
  requestId: z.string().regex(/^rpc_[0-9A-HJKMNP-TV-Z]{26}$/),
  counter: z.number().int().nonnegative(),
  method: z.string().regex(/^[a-z][a-z0-9_.-]{0,127}$/).optional(),
  ciphertext: z.string().min(1),
}).strict().superRefine((frame, context) => {
  if (frame.kind === 'request' && frame.method === undefined) context.addIssue({ code: 'custom', path: ['method'], message: 'request envelopes require method' })
  if (frame.kind !== 'request' && frame.method !== undefined) context.addIssue({ code: 'custom', path: ['method'], message: 'only request envelopes carry method' })
})

export type RemoteControlFrame = z.infer<typeof zRemoteControlFrame>
export type RemoteRelayFrame = z.infer<typeof zRemoteRelayFrame>
export type RemoteRpcEnvelope = z.infer<typeof zRemoteRpcEnvelope>
export type RemoteConnectionState = 'IDLE' | 'CONNECTING' | 'AUTHENTICATED' | 'READY' | 'CLOSING' | 'CLOSED' | 'REVOKED'

export function parseRemoteControlFrame(value: unknown): RemoteControlFrame {
  return zRemoteControlFrame.parse(value)
}

export function remoteWebSocketUrl(baseUrl: string | URL): string {
  const url = new URL('/remote/ws/v1', baseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

export function isRemoteCapability(value: string): value is RemoteCapability {
  return (REMOTE_CAPABILITIES as readonly string[]).includes(value)
}

export function isRemoteTransport(value: string): value is RemoteTransport {
  return (REMOTE_TRANSPORTS as readonly string[]).includes(value)
}

// Diagnostics exposed to the local view contain no peer IDs, addresses or SDP.
export const zRemoteLinkStats = z.strictObject({
  route: z.enum(['relay', 'lan', 'p2p', 'turn', 'webrtc']),
  direct: z.enum(['policy', 'unsupported', 'probing', 'cooldown', 'active']),
  rttMs: z.number().int().nonnegative().nullable(),
  sentBytes: z.number().int().nonnegative(),
  receivedBytes: z.number().int().nonnegative(),
  connectedMs: z.number().int().nonnegative(),
  queueDepth: z.number().int().nonnegative(),
})
export type RemoteLinkStats = z.infer<typeof zRemoteLinkStats>
