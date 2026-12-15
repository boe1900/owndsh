import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserPeerFactory } from './browser-peer';

afterEach(() => vi.unstubAllGlobals());

async function setup(iceServers: RTCIceServer[] = []) {
  const channel = Object.assign(new EventTarget(), {
    label: 'owndsh', ordered: true, maxRetransmits: null, maxPacketLifeTime: null,
    readyState: 'open', bufferedAmount: 50, send: vi.fn(), close: vi.fn(),
  });
  const rtc = Object.assign(new EventTarget(), {
    createDataChannel: vi.fn(() => channel),
    iceGatheringState: 'gathering',
    connectionState: 'connected',
    getStats: vi.fn(async () => new Map<string, object>()),
    localDescription: { sdp: 'pending' },
    createOffer: async () => ({ type: 'offer' }),
    setRemoteDescription: vi.fn(),
    setLocalDescription: vi.fn(),
    close: vi.fn(),
  });
  const config = vi.fn();
  vi.stubGlobal('RTCPeerConnection', class {
    constructor(options: RTCConfiguration) { config(options); return rtc; }
  });
  const events = { open: vi.fn(), close: vi.fn(), message: vi.fn() };
  const peer = await browserPeerFactory(iceServers)(events);
  expect(config).toHaveBeenCalledWith({ iceServers });
  return { peer, rtc, events, channel };
}

describe('browser direct peer', () => {
  it('uses the ticket ICE servers, waits for candidates, and delivers ordered binary messages', async () => {
    const { peer, rtc, channel, events } = await setup([{ urls: 'stun:ticket.invalid' }]);
    const offer = peer.offer();
    await vi.waitFor(() => expect(rtc.setLocalDescription).toHaveBeenCalledOnce());
    expect(rtc.createDataChannel).toHaveBeenCalledWith('owndsh', { ordered: true });
    rtc.localDescription.sdp = 'a=candidate:local';
    rtc.iceGatheringState = 'complete';
    rtc.dispatchEvent(new Event('icegatheringstatechange'));
    expect(await offer).toBe('a=candidate:local');
    await peer.accept('remote');
    expect(rtc.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'remote' });
    channel.dispatchEvent(new Event('open'));
    expect(events.open).toHaveBeenCalledOnce();
    const bytes = Uint8Array.of(0, 255);
    channel.dispatchEvent(new MessageEvent('message', { data: bytes.buffer }));
    expect(events.message).toHaveBeenCalledWith(bytes);
    peer.send(bytes);
    expect(channel.send).toHaveBeenCalledWith(bytes);
    expect(peer.bufferedAmount).toBe(50);
    channel.dispatchEvent(new MessageEvent('message', { data: 'text' }));
    channel.dispatchEvent(new Event('close'));
    expect(events.close).toHaveBeenCalledOnce();
    expect(events.message).toHaveBeenCalledOnce();
    expect(rtc.close).toHaveBeenCalledOnce();
  });

  it('survives temporary disconnection and reports only the selected ICE route', async () => {
    const { peer, rtc, channel, events } = await setup();
    rtc.iceGatheringState = 'complete';
    rtc.getStats.mockResolvedValue(new Map<string, object>([
      ['transport', { type: 'transport', selectedCandidatePairId: 'selected' }],
      ['other', { type: 'candidate-pair', localCandidateId: 'relay', remoteCandidateId: 'remote' }],
      ['selected', { type: 'candidate-pair', localCandidateId: 'local', remoteCandidateId: 'remote' }],
      ['relay', { candidateType: 'relay' }],
      ['local', { candidateType: 'host', address: '192.168.0.1' }],
      ['remote', { candidateType: 'host', address: '192.168.0.2' }],
    ]));
    await peer.offer();
    expect(peer.route).toBe('webrtc');
    channel.dispatchEvent(new Event('open'));
    await vi.waitFor(() => expect(peer.route).toBe('lan'));
    rtc.connectionState = 'disconnected';
    rtc.dispatchEvent(new Event('connectionstatechange'));
    expect(events.close).not.toHaveBeenCalled();
    rtc.connectionState = 'failed';
    rtc.dispatchEvent(new Event('connectionstatechange'));
    expect(events.close).toHaveBeenCalledOnce();
  });

  it('cancels pending gathering on relay fallback without reporting another loss', async () => {
    const { peer, rtc, events } = await setup();
    const offer = peer.offer();
    await vi.waitFor(() => expect(rtc.setLocalDescription).toHaveBeenCalledOnce());
    peer.close();
    await expect(offer).rejects.toThrow();
    expect(rtc.close).toHaveBeenCalledOnce();
    expect(events.close).not.toHaveBeenCalled();
  });
});
