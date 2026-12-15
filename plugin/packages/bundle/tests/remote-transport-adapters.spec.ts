import { Socket } from 'node:dgram'
import { expect, it, vi } from 'vitest'
import { createNodePeerFactory, filterNativeSdp, overlayAddresses } from '../src/remote/transport-adapters.js'

it('connects two real ordered Node channels with complete SDP and no default STUN traffic', async () => {
  const create = createNodePeerFactory([], '127.0.0.1')
  const callbacks = () => ({ open: vi.fn(), message: vi.fn(), close: vi.fn() })
  const left = callbacks(), right = callbacks()
  const sent = vi.spyOn(Socket.prototype, 'send')
  const controller = await create(left)
  const host = await create(right)
  try {
    expect(controller.route).toBe('webrtc')
    expect(() => host.send(new Uint8Array(1))).toThrow()
    const offer = await controller.offer()
    const answer = await host.answer(offer)
    for (const sdp of [offer, answer]) {
      expect(sdp).toContain('a=candidate:')
      expect(sdp).toContain('127.0.0.1')
      expect(sdp).toContain('a=end-of-candidates')
    }
    await controller.accept(answer)
    await vi.waitFor(() => {
      expect(left.open).toHaveBeenCalledOnce()
      expect(right.open).toHaveBeenCalledOnce()
    }, { timeout: 5000 })
    expect(controller.route).toBe('lan')
    expect(host.route).toBe('lan')
    const large = Buffer.alloc(16_384, 0xff)
    controller.send(large)
    controller.send(Uint8Array.of(1, 0, 255))
    host.send(Uint8Array.of(42))
    await vi.waitFor(() => {
      expect(left.message).toHaveBeenCalledOnce()
      expect(right.message).toHaveBeenCalledTimes(2)
    }, { timeout: 5000 })
    expect(right.message.mock.calls[0]![0].equals(large)).toBe(true)
    expect(Array.from(right.message.mock.calls[1]![0])).toEqual([1, 0, 255])
    expect(Array.from(left.message.mock.calls[0]![0])).toEqual([42])
    expect(controller.bufferedAmount).toBe(0)
    expect(sent.mock.calls.length).toBeGreaterThan(0)
    for (const args of sent.mock.calls) expect(args.filter(param => typeof param === 'string')).toEqual(['127.0.0.1'])
    controller.close()
    expect(() => controller.send(new Uint8Array(1))).toThrow()
  } finally {
    controller.close()
    host.close()
    sent.mockRestore()
  }
}, 15_000)

it('only restores recognized overlay addresses skipped by ICE enumeration', () => {
  const nic = (address: string) => ({ address, internal: false } as import('node:os').NetworkInterfaceInfo)
  expect(overlayAddresses({
    utun0: [nic('100.64.0.1'), nic('fd7a:115c:a1e0::1234'), nic('fe80::2'), nic('10.0.0.2')],
    utun1: [nic('100.64.0.2'), nic('fe80::3')],
    tailscale0: [nic('100.127.0.1'), nic('100.128.0.1')],
    en0: [nic('2001:db8::ff'), nic('192.168.1.2')],
  })).toEqual(['100.64.0.1', 'fd7a:115c:a1e0::1234', '100.127.0.1'])
})

it('tolerates a brief ICE interruption, tracks the selected pair and closes once on sustained loss', async () => {
  const raw = {
    connectionState: 'connected',
    onconnectionstatechange: () => {},
    close: vi.fn(async () => {}),
    iceTransports: [{ getSelectedCandidatePair: () => ({
      local: { type: 'host', address: '2001:db8::1' }, remote: { type: 'host', address: '2001:db8::2' },
    }) }],
  }
  vi.doMock('werift', () => ({ RTCPeerConnection: class { constructor() { return raw } } }))
  vi.useFakeTimers()
  const events = { open: vi.fn(), message: vi.fn(), close: vi.fn() }
  try {
    const peer = await createNodePeerFactory([])(events)
    expect(peer.route).toBe('p2p')
    raw.connectionState = 'disconnected'
    raw.onconnectionstatechange()
    await vi.advanceTimersByTimeAsync(4000)
    raw.connectionState = 'connected'
    raw.onconnectionstatechange()
    await vi.advanceTimersByTimeAsync(5000)
    expect(events.close).not.toHaveBeenCalled()
    raw.connectionState = 'disconnected'
    raw.onconnectionstatechange()
    await vi.advanceTimersByTimeAsync(5000)
    peer.close()
    expect(events.close).toHaveBeenCalledOnce()
    expect(raw.close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.doUnmock('werift'); vi.useRealTimers() }
})

it('keeps the same host candidate filters when native ICE enumerates virtual interfaces', () => {
  const nic = (address: string, internal = false) => ({ address, internal } as import('node:os').NetworkInterfaceInfo)
  const interfaces = {
    lo0: [nic('127.0.0.1', true)],
    en0: [nic('192.168.0.1'), nic('fe80::1'), nic('169.254.1.1')],
    utun0: [nic('100.64.0.1'), nic('fd7a:115c:a1e0::1234'), nic('10.0.0.2')],
    utun1: [nic('100.64.0.2')],
  }
  const host = (address: string) => 'a=candidate:1 1 udp 100 ' + address + ' 1234 typ host'
  const relay = 'a=candidate:2 1 udp 101 203.0.113.1 1234 typ relay raddr '
  const lines = ['c=IN IP4 127.0.0.1', ...Object.values(interfaces).flat().map(entry => host(entry.address)),
    relay + '10.0.0.2 rport 1010', relay + '192.168.0.1 rport 1020']
  expect(filterNativeSdp(lines.join('\r\n'), interfaces).split('\r\n')).toEqual([
    'c=IN IP4 0.0.0.0', host('192.168.0.1'), host('100.64.0.1'), host('fd7a:115c:a1e0::1234'), relay + '192.168.0.1 rport 1020',
  ])
  expect(() => filterNativeSdp(host('127.0.0.1'), interfaces)).toThrow('ENT_REMOTE_NETWORK')
})
