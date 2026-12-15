export const REMOTE_CORE_VERSION = 1 as const
export * from './noise.js'
export * from './carrier.js'
export * from './carrier-types.js'
export * from './carrier-tunnel.js'
export {
  MAX_MUX_TRANSFER_BYTES, MUX_TRANSFER_TIMEOUT_MS, MUX_TRANSFER_PATH_PREFIX, muxTransferPath,
  muxTransferDescriptorSchema, muxTransferAckSchema, type MuxTransferDescriptor, type MuxTransferAck,
} from './mux-transfer.js'
export * from './secure-link.js'
export { remoteNetworkProfile, type RemoteNetworkProfile } from './routes.js'
export type { DirectPeerFactory, DirectPeerEvents, DirectPeer } from './direct.js'
export { recoverRemoteLink, remoteLinkRetryable } from './recovery.js'
export { classifyIceRoute } from './ice-route.js'
export { SendWindow } from './send-window.js'
export type { RelaySocket } from './relay-channel.js'
