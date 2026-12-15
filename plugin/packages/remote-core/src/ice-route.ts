interface Candidate { type: string; address?: string | undefined }

// Only label host pairs on the same apparent local subnet as LAN. Overlay/CGNAT,
// public IPv6 and redacted candidates provide no such evidence.
function localPrefix(address: string | undefined): string | undefined {
  if (!address) return
  if (address.endsWith('.local')) return 'mdns'
  if (address === '::1') return 'loopback'
  const scope = address.toLowerCase().split('%')[0]!
  if (/^fe[89ab][0-9a-f]:/.test(scope)) return 'link-local-v6'
  const fields = address.split('.')
  if (fields.length !== 4 || fields.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return
  const [a, b, c] = fields.map(Number)
  if (a === 127) return 'loopback'
  if (a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return `${a}.${b}.${c}`
}

export function classifyIceRoute(local: Candidate, remote: Candidate): 'lan' | 'p2p' | 'turn' | 'webrtc' {
  if (local.type === 'relay' || remote.type === 'relay') return 'turn'
  if (![local, remote].every(candidate => ['host', 'srflx', 'prflx'].includes(candidate.type))) return 'webrtc'
  if (local.type === 'host' && remote.type === 'host') {
    const subnet = localPrefix(local.address)
    if (subnet && subnet === localPrefix(remote.address)) return 'lan'
  }
  return 'p2p'
}
