// This entry point runs only as a forked process. Loading a missing or
// incompatible optional binary must never take down the Host or its relay.
import { createRequire } from 'node:module'
import { networkInterfaces } from 'node:os'
import { classifyIceRoute } from '@owndsh/remote-core/ice-route'
import { filterNativeSdp } from './transport-adapters.js'
import { MAX_QUEUED, charge, type NativeRequest, type NativeResponse, type Route } from './peer-protocol.js'

const { RTCPeerConnection: NativePeer } = createRequire(import.meta.url)('@roamhq/wrtc') as {
  RTCPeerConnection: typeof RTCPeerConnection
}
let peer: RTCPeerConnection
let channel: RTCDataChannel | undefined
let closed = false, opened = false
let disconnectTimer: NodeJS.Timeout | undefined
let inbound = 0, buffered = 0
let poll: NodeJS.Timeout | undefined

function post(message: NativeResponse) {
  if (!closed) process.send!(message)
}
function close() {
  if (closed) return
  closed = true
  peer?.close()
  process.send!({ kind: 'close' } satisfies NativeResponse, () => process.exit(0))
}
process.on('disconnect', () => process.exit(0))

// wrtc 0.10 does not expose bufferedamountlow. Poll only while SCTP has
// outstanding data and publish changes, so the parent never waits on a stale count.
function updateBuffer(consumed = 0) {
  if (closed || !channel) return
  const current = channel.bufferedAmount
  if (consumed || buffered !== current) post({ kind: 'buffer', consumed, buffered: current })
  buffered = current
  if (current && !poll) poll = setTimeout(() => { poll = undefined; updateBuffer() }, 10)
}

async function selectedRoute(): Promise<Route> {
  const stats = await peer.getStats()
  for (const report of stats.values()) {
    if (report.type !== 'transport' || !report.selectedCandidatePairId) continue
    const pair = stats.get(report.selectedCandidatePairId)
    const local = stats.get(pair?.localCandidateId), remote = stats.get(pair?.remoteCandidateId)
    if (!local?.candidateType || !remote?.candidateType) continue
    return classifyIceRoute(
      { type: local.candidateType, address: local.address },
      { type: remote.candidateType, address: remote.address },
    )
  }
  return 'webrtc'
}

function attach(next: RTCDataChannel) {
  // wrtc uses uint16(-1) for the Web API's null reliability limits.
  const unlimited = (limit: number | null) => limit === null || limit === 65535
  if (closed || channel || next.label !== 'owndsh' || !next.ordered ||
      !unlimited(next.maxRetransmits) || !unlimited(next.maxPacketLifeTime)) {
    next.close()
    return
  }
  channel = next
  next.binaryType = 'arraybuffer'
  next.onmessage = ({ data }) => {
    if (closed) return
    if (!(data instanceof ArrayBuffer)) { close(); return }
    const bytes = new Uint8Array(data)
    inbound += charge(bytes)
    if (inbound > MAX_QUEUED) { close(); return }
    post({ kind: 'message', bytes })
  }
  next.onclose = next.onerror = close
  const open = async () => {
    if (closed || opened) return
    opened = true
    const route = await selectedRoute().catch(() => 'webrtc' as const)
    post({ kind: 'open', route })
  }
  next.onopen = open
  if (next.readyState === 'open') void open()
}

async function gather(description: RTCSessionDescriptionInit) {
  await peer.setLocalDescription(description)
  if (peer.iceGatheringState !== 'complete') {
    await new Promise<void>(resolve => {
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') resolve()
      }
    })
  }
  const sdp = filterNativeSdp(peer.localDescription?.sdp ?? '', networkInterfaces())
  post({ kind: 'description', sdp })
}

async function handle(request: NativeRequest) {
  if (closed) return
  switch (request.kind) {
    case 'init':
      peer = new NativePeer({ iceServers: request.iceServers.map(({ urls, username, credential }) => ({
        urls, ...(username === undefined ? {} : { username }), ...(credential === undefined ? {} : { credential }),
      })) })
      peer.ondatachannel = event => attach(event.channel)
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'disconnected') {
          disconnectTimer ??= setTimeout(close, 5_000)
          return
        }
        clearTimeout(disconnectTimer)
        disconnectTimer = undefined
        if (peer.connectionState === 'failed' || peer.connectionState === 'closed') close()
      }
      post({ kind: 'ready' })
      break
    case 'offer':
      attach(peer.createDataChannel('owndsh', { ordered: true }))
      await gather(await peer.createOffer())
      break
    case 'answer':
      await peer.setRemoteDescription({ type: 'offer', sdp: request.sdp })
      await gather(await peer.createAnswer())
      break
    case 'accept':
      await peer.setRemoteDescription({ type: 'answer', sdp: request.sdp })
      post({ kind: 'description', sdp: '' })
      break
    case 'send':
      if (channel?.readyState !== 'open') { close(); return }
      channel.send(request.bytes.slice())
      updateBuffer(charge(request.bytes))
      break
    case 'received': inbound -= request.size; break
    case 'close': close()
  }
}

process.on('message', (request: NativeRequest) => { void handle(request).catch(close) })
