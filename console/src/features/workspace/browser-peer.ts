import { classifyIceRoute, type DirectPeer, type DirectPeerFactory } from '@owndsh/remote-core';

export function browserPeerFactory(iceServers: RTCIceServer[]): DirectPeerFactory {
  return async events => {
    const peer = new RTCPeerConnection({ iceServers });
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let channel: RTCDataChannel | undefined;
    let route: NonNullable<DirectPeer['route']> = 'webrtc';
    const updateRoute = async () => {
      const stats = await peer.getStats();
      if (signal.aborted) return;
      for (const report of stats.values()) {
        if (report.type !== 'transport' || !report.selectedCandidatePairId) continue;
        const pair = stats.get(report.selectedCandidatePairId);
        const local = stats.get(pair?.localCandidateId);
        const remote = stats.get(pair?.remoteCandidateId);
        if (!local?.candidateType || !remote?.candidateType) continue;
        route = classifyIceRoute({ type: local.candidateType, address: local.address }, { type: remote.candidateType, address: remote.address });
        return;
      }
    };
    const close = () => {
      if (signal.aborted) return;
      lifetime.abort();
      channel?.close();
      peer.close();
    };
    const lost = () => {
      if (signal.aborted) return;
      close();
      events.close();
    };
    const bind = (data: RTCDataChannel) => {
      if (channel || data.label !== 'owndsh' || !data.ordered || data.maxRetransmits !== null || data.maxPacketLifeTime !== null) {
        data.close();
        lost();
        return;
      }
      channel = data;
      data.binaryType = 'arraybuffer';
      data.addEventListener('open', () => {
        events.open();
        const refresh = () => { void updateRoute().catch(() => {}); };
        refresh();
        peer.sctp?.transport.iceTransport.addEventListener('selectedcandidatepairchange', refresh, { signal });
      }, { signal, once: true });
      data.addEventListener('message', ({ data }) => {
        if (data instanceof ArrayBuffer) events.message(new Uint8Array(data));
        else lost();
      }, { signal });
      data.addEventListener('close', lost, { signal });
      data.addEventListener('error', lost, { signal });
    };
    peer.addEventListener('datachannel', event => bind(event.channel), { signal });
    peer.addEventListener('connectionstatechange', () => {
      // A transient disconnect can resolve after the network interface changes.
      if (peer.connectionState === 'failed' || peer.connectionState === 'closed') lost();
    }, { signal });

    // Signaling carries one complete SDP per side, without trickled candidates.
    const gather = async (description: RTCSessionDescriptionInit) => {
      await peer.setLocalDescription(description);
      signal.throwIfAborted();
      if (peer.iceGatheringState !== 'complete') {
        await new Promise<void>((resolve, reject) => {
          const cancel = () => reject(signal.reason);
          const check = () => {
            if (peer.iceGatheringState !== 'complete') return;
            signal.removeEventListener('abort', cancel);
            peer.removeEventListener('icegatheringstatechange', check);
            resolve();
          };
          signal.addEventListener('abort', cancel, { once: true });
          peer.addEventListener('icegatheringstatechange', check, { signal });
        });
      }
      signal.throwIfAborted();
      if (!peer.localDescription?.sdp) throw new Error('ENT_REMOTE_PROTOCOL');
      return peer.localDescription.sdp;
    };
    return {
      async offer() {
        bind(peer.createDataChannel('owndsh', { ordered: true }));
        return gather(await peer.createOffer());
      },
      async answer(sdp) {
        await peer.setRemoteDescription({ type: 'offer', sdp });
        return gather(await peer.createAnswer());
      },
      accept: sdp => peer.setRemoteDescription({ type: 'answer', sdp }),
      send(bytes) {
        if (channel?.readyState !== 'open') throw new Error('ENT_REMOTE_DIRECT_LOST');
        channel.send(bytes.slice());
      },
      get route() { return route; },
      get bufferedAmount() { return channel?.bufferedAmount ?? 0; },
      close,
    };
  };
}
