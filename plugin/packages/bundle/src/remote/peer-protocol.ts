import type { DirectPeer } from '@owndsh/remote-core'
import type { RemoteControlFrame } from '@owndsh/contracts'

export type IceServers = Extract<RemoteControlFrame, { type: 'connect.request' }>['payload']['iceServers']
export type Route = NonNullable<DirectPeer['route']>
export type Description = { kind: 'offer' } | { kind: 'answer' | 'accept'; sdp: string }
export type Request = Description | { kind: 'close' } | { kind: 'send'; bytes: Uint8Array }
export type Response = { kind: 'open'; route: Route } | { kind: 'message'; bytes: Uint8Array }
  | { kind: 'description'; sdp: string } | { kind: 'close' }
export interface PeerInit {
  iceServers: IceServers
  bindIPv4: string | undefined
  counters: Int32Array<SharedArrayBuffer>
}

// The sender reserves space before enqueueing; the other thread releases it
// after consumption. A minimum charge also bounds queues of tiny control frames.
export const OUTBOUND = 0, INBOUND = 1
export const charge = (bytes: Uint8Array) => Math.max(256, bytes.byteLength)
export const MAX_QUEUED = 1024 * 1024

// Processes cannot share the worker's atomic counters. Acknowledge delivery
// across IPC separately from the number of bytes waiting in SCTP.
export type NativeRequest = Request | { kind: 'init'; iceServers: IceServers } | { kind: 'received'; size: number }
export type NativeResponse = Response | { kind: 'ready' } | { kind: 'buffer'; consumed: number; buffered: number }
