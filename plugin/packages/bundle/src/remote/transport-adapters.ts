import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { classifyIceRoute } from '@owndsh/remote-core/ice-route'
import type { DirectPeerFactory } from '@owndsh/remote-core'
import type { IceServers } from './peer-protocol.js'
import type { RTCDataChannel, RTCSessionDescription } from 'werift'

// werift skips tun/utun. Only opt recognized overlay addresses back in.
export function overlayAddresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string[] {
  const result = new Set<string>()
  for (const [name, entries] of Object.entries(interfaces)) {
    const addresses = entries?.filter(entry => !entry.internal).map(entry => entry.address) ?? []
    const tailscaleV6 = (address: string) => /^fd7a:115c:a1e0:/i.test(address)
    if (!/^tailscale/i.test(name) && !addresses.some(tailscaleV6)) continue
    for (const address of addresses) {
      if (tailscaleV6(address) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)) result.add(address)
    }
  }
  return [...result]
}

export function createNodePeerFactory(iceServers: IceServers, bindIPv4?: string, drained?: () => void): DirectPeerFactory {
  return async events => {
    const { RTCPeerConnection } = await import('werift')
    const peer = new RTCPeerConnection({
      iceServers: iceServers.map(({ urls, username, credential }) => ({
        urls, ...(username === undefined ? {} : { username }), ...(credential === undefined ? {} : { credential }),
      })),
      ...(bindIPv4 ? { iceInterfaceAddresses: { udp4: bindIPv4 } } : { iceAdditionalHostAddresses: overlayAddresses(networkInterfaces()) }),
      iceUseLinkLocalAddress: false,
    })
    let channel: RTCDataChannel | undefined
    let closed = false
    let disconnectTimer: ReturnType<typeof setTimeout> | undefined
    function close() {
      if (closed) return
      closed = true
      clearTimeout(disconnectTimer)
      void peer.close().catch(() => {})
    }
    function lost() {
      if (closed) return
      close()
      events.close()
    }
    function attach(next: RTCDataChannel) {
      if (closed || channel || next.label !== 'owndsh' || !next.ordered || next.maxRetransmits !== null || next.maxPacketLifeTime !== null) {
        next.close()
        return
      }
      channel = next
      if (drained) next.bufferedAmountLow.subscribe(drained)
      next.onmessage = ({ data }) => {
        if (closed) return
        if (typeof data === 'string') lost()
        else events.message(data)
      }
      next.onclose = next.onerror = lost
      next.onopen = () => { if (!closed) events.open() }
      if (next.readyState === 'open') next.onopen()
    }
    peer.ondatachannel = ({ channel }) => attach(channel)
    peer.onconnectionstatechange = () => {
      if (closed) return
      if (peer.connectionState === 'disconnected') {
        disconnectTimer ??= setTimeout(lost, 5_000)
        disconnectTimer.unref?.()
        return
      }
      clearTimeout(disconnectTimer)
      disconnectTimer = undefined
      if (peer.connectionState === 'failed' || peer.connectionState === 'closed') lost()
    }
    async function gather(description: RTCSessionDescription): Promise<string> {
      // werift 0.26 的 ICE 层在未配置 STUN 时会回填公共地址。仅使用平台下发的服务器。
      for (const { connection } of peer.iceTransports) {
        if (connection.options.stunServer === undefined) delete connection.stunServer
      }
      await peer.setLocalDescription(description)
      const sdp = peer.localDescription?.sdp
      if (closed || !sdp || !sdp.includes('a=candidate:')) throw new Error('ENT_REMOTE_NETWORK')
      return sdp
    }
    return {
      async offer() {
        attach(peer.createDataChannel('owndsh', { ordered: true }))
        return gather(await peer.createOffer())
      },
      async answer(sdp) {
        await peer.setRemoteDescription({ type: 'offer', sdp })
        return gather(await peer.createAnswer())
      },
      async accept(sdp) { await peer.setRemoteDescription({ type: 'answer', sdp }) },
      send(bytes) {
        if (closed || channel?.readyState !== 'open') throw new Error('ENT_REMOTE_NETWORK')
        channel.send(Buffer.from(bytes))
      },
      get route() {
        const pair = peer.iceTransports[0]?.getSelectedCandidatePair()
        if (!pair) return 'webrtc'
        return classifyIceRoute(
          { type: pair.local.type ?? '', address: pair.local.address ?? undefined },
          { type: pair.remote.type ?? '', address: pair.remote.address ?? undefined },
        )
      },
      get bufferedAmount() { return channel?.bufferedAmount ?? 0 },
      close,
    }
  }
}

// libwebrtc enumerates loopback, virtual and link-local addresses itself.
// Keep the same host candidate policy as werift, including overlay exceptions.
export function filterNativeSdp(sdp: string, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string {
  const hosts = new Set(overlayAddresses(interfaces))
  for (const [name, entries] of Object.entries(interfaces)) {
    if (/^(ipsec|tun|utun|tap|vmnet|veth)/i.test(name)) continue
    for (const { internal, address } of entries ?? []) {
      if (!internal && !/^(169\.254\.|fe[89ab][0-9a-f]:)/i.test(address)) hosts.add(address)
    }
  }
  const mapped = new Set<string>()
  // A TURN candidate can refer to a public mapped address instead of a local NIC.
  // Allow such references only when the mapped candidate itself passes the filter.
  const candidates = sdp.split(/\r?\n/)
  for (const line of candidates) {
    if (!line.startsWith('a=candidate:')) continue
    const fields = line.split(/\s+/)
    if (fields[7] === 'srflx' && hosts.has(fields[fields.indexOf('raddr') + 1]!)) mapped.add(fields[4]!)
  }
  const lines = candidates.filter(line => {
    if (!line.startsWith('a=candidate:')) return true
    const fields = line.split(/\s+/)
    if (fields[7] === 'host') return hosts.has(fields[4]!)
    const related = fields.indexOf('raddr')
    const base = fields[related + 1]!
    return related < 0 || hosts.has(base) || (fields[7] === 'relay' && mapped.has(base)) || ['::', '0.0.0.0'].includes(base)
  })
  if (!lines.some(line => line.startsWith('a=candidate:'))) throw new Error('ENT_REMOTE_NETWORK')
  // The default connection line can also contain a rejected host address.
  return lines.map(line => line.startsWith('c=IN ') ? 'c=IN IP4 0.0.0.0' : line).join('\r\n')
}
