package com.owndsh.enterprise.remote;

import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.DefaultChannelPromise;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketFrame;
import io.netty.util.AttributeKey;
import io.netty.util.concurrent.EventExecutor;
import io.netty.util.concurrent.ImmediateEventExecutor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import tools.jackson.databind.json.JsonMapper;

import java.time.Clock;
import java.util.concurrent.ConcurrentHashMap;
import java.util.Map;

// The peer scope owns routing and all per-channel write counters. Netty
// completions take the same monitor before touching either.
final class RemoteGatewayTransport {
    private final RemoteGateway gateway;
    private final JsonMapper json;
    private final Clock clock;
    private record Bridge(RemotePipe pipe, RemoteRelayProof proof) {}
    private final Map<Peer, Bridge> bridges = new ConcurrentHashMap<>();
    private static final AttributeKey<OutboundState> OUTBOUND = AttributeKey.valueOf(RemoteGateway.class, "outbound");
    private static final int MAX_PENDING_BYTES = 4 * 1024 * 1024;
    private static final int MAX_PENDING_FRAMES = 256;
    private static final int WEBSOCKET_HEADER_BYTES = 10;

    RemoteGatewayTransport(RemoteGateway gateway, JsonMapper json, Clock clock) {
        this.gateway = gateway;
        this.json = json;
        this.clock = clock;
    }

    RemotePipe bridge(Peer peer) {
        var bridge = bridges.get(peer);
        return bridge == null ? null : bridge.pipe();
    }

    RemoteRelayProof ingressProof(Peer peer, RemotePipe pipe) {
        var bridge = bridges.get(peer);
        return bridge != null && bridge.pipe() == pipe && gateway.peer(peer.peerId()) == peer ? bridge.proof() : null;
    }

    void drain() {
        for (Peer controller : java.util.List.copyOf(bridges.keySet())) stopBridge(controller, true);
    }

    void stop(Channel channel) { outbound(channel).phase = OutboundPhase.STOPPED; }

    boolean open(Peer peer) {
        if (peer.inbound() != null) return peer.inbound().active();
        return peer.channel().isActive() && !RemoteWebSocketHandler.closing(peer.channel())
            && outbound(peer.channel()).phase == OutboundPhase.OPEN;
    }

    ObjectNode rootFrame(String type, JsonNode payload) {
        return json.createObjectNode().put("v", RemoteProtocol.VERSION).put("type", type)
            .put("id", frameId()).put("ts", clock.millis()).set("payload", payload.deepCopy());
    }

    void send(Peer peer, JsonNode value) {
        if (peer.inbound() == null) send(peer.channel(), value);
        else forward(peer, peer.inbound(), json.writeValueAsBytes(value));
    }

    void send(Peer peer, BinaryWebSocketFrame frame) {
        if (peer.inbound() == null) send(peer.channel(), frame);
        else {
            try { forward(peer, peer.inbound(), ByteBufUtil.getBytes(frame.content())); }
            finally { frame.release(); }
        }
    }

    void reject(Peer peer, int code, String reason) {
        if (peer.inbound() == null) reject(peer.channel(), code, reason);
        else peer.inbound().stop(code);
    }

    void send(Channel channel, JsonNode value) {
        send(channel, new TextWebSocketFrame(json.writeValueAsString(value)));
    }

    void send(Channel channel, WebSocketFrame frame) {
        OutboundState outbound = outbound(channel);
        if (!channel.isActive() || RemoteWebSocketHandler.closing(channel) || outbound.phase != OutboundPhase.OPEN) {
            frame.release();
            return;
        }
        var handler = channel.pipeline().context(RemoteWebSocketHandler.class);
        EventExecutor executor = handler == null || handler.executor() == channel.eventLoop()
            ? ImmediateEventExecutor.INSTANCE : handler.executor();
        var promise = new DefaultChannelPromise(channel, executor);
        int bytes = frame.content().readableBytes() + WEBSOCKET_HEADER_BYTES;
        if (outbound.pendingFrames == MAX_PENDING_FRAMES || bytes > MAX_PENDING_BYTES - outbound.pendingBytes) {
            frame.release();
            failOutbound(channel, outbound, "outbound backlog exceeded");
            return;
        }
        outbound.pendingBytes += bytes;
        outbound.pendingFrames++;
        promise.addListener(future -> completeWrite(channel, outbound, bytes, future.isSuccess()));
        // Netty 负责提交后的 frame；包括 eventloop 拒绝和 promise 校验抛错，均不能在此再次释放。
        try {
            channel.writeAndFlush(frame, promise);
        } catch (RuntimeException exception) {
            promise.tryFailure(exception);
        }
    }

    private void completeWrite(Channel channel, OutboundState outbound, int bytes, boolean success) {
        try (var scope = gateway.locks.peer(RemoteGateway.key(channel))) {
            outbound.pendingBytes -= bytes;
            outbound.pendingFrames--;
            if (!success) failOutbound(channel, outbound, "outbound write failed");
        }
    }

    private void failOutbound(Channel channel, OutboundState outbound, String reason) {
        if (outbound.phase != OutboundPhase.OPEN) return;
        outbound.phase = OutboundPhase.STOPPED;
        Peer peer = gateway.peer(channel.attr(RemoteWebSocketHandler.PEER_ID).get());
        if (peer != null && peer.channel() == channel) gateway.closePeer(peer, RemoteProtocol.CLOSE_SERVER_DRAINING, reason);
        else reject(channel, RemoteProtocol.CLOSE_SERVER_DRAINING, reason);
    }

    private OutboundState outbound(Channel channel) {
        OutboundState outbound = channel.attr(OUTBOUND).get();
        if (outbound == null) {
            outbound = new OutboundState();
            channel.attr(OUTBOUND).set(outbound);
        }
        return outbound;
    }

    void sendError(Peer peer, String code, String message, boolean retryable) {
        send(peer, rootFrame("error", json.createObjectNode().put("code", code).put("message", message).put("retryable", retryable)));
    }

    void reject(Channel channel, int code, String reason) {
        outbound(channel).phase = OutboundPhase.STOPPED;
        RemoteWebSocketHandler.close(channel, code, reason);
    }

    void forward(Peer peer, RemotePipe pipe, byte[] data) {
        if (!pipe.send(data)) gateway.closePeer(peer, RemoteProtocol.CLOSE_SERVER_DRAINING, "remote stream unavailable");
    }

    void stopBridge(Peer peer, boolean network) {
        var bridge = bridges.remove(peer);
        if (bridge == null) return;
        var pipe = bridge.pipe();
        if (network) {
            try {
                network = gateway.authorizedPeer(peer);
            } catch (RuntimeException unavailable) {
                network = false;
            }
        }
        pipe.stop(network ? RemoteProtocol.CLOSE_SERVER_DRAINING : RemoteProtocol.CLOSE_NORMAL);
    }

    void startBridge(RemoteMesh mesh, Peer controller, JsonNode request, RemoteOwners.Route route, boolean resume) {
        var pipe = new RemotePipe(new RemotePipe.Receiver() {
            @Override public void receive(RemotePipe pipe, byte[] data) {
                gateway.ingress(controller, pipe, data[0] != '{', () -> {
                    WebSocketFrame frame = data[0] == '{' ? new TextWebSocketFrame(Unpooled.wrappedBuffer(data))
                        : new BinaryWebSocketFrame(Unpooled.wrappedBuffer(data));
                    send(controller.channel(), frame);
                });
            }

            @Override public void ended(RemotePipe pipe, int code) {
                try (var scope = gateway.locks.peer(controller.peerId())) {
                    if (bridge(controller) == pipe) {
                        bridges.remove(controller);
                        gateway.closePeer(controller, code, "remote stream lost");
                    }
                }
            }
        });
        bridges.put(controller, new Bridge(pipe, new RemoteRelayProof()));
        try {
            mesh.connect(route, pipe, new RemoteMesh.Open(RemoteProtocol.PROTOCOL_SHA256, route.generation(),
                controller.peerId(), controller.publicKey(), controller.identity(), resume, request));
        } catch (RuntimeException failure) {
            gateway.closePeer(controller, RemoteProtocol.CLOSE_SERVER_DRAINING, "remote stream unavailable");
        }
    }

    RemotePipe.Receiver inbound() {
        return new RemotePipe.Receiver() {
            private Peer source;
            @Override public void receive(RemotePipe pipe, byte[] data) {
                if (source == null) {
                    var open = json.readValue(data, RemoteMesh.Open.class);
                    try (var scope = gateway.locks.connect(open.controller(),
                        open.request().path("deviceId").asText(), open.request().path("linkId").asText())) {
                        source = gateway.acceptController(open, pipe);
                        gateway.connectRequest(source, open.request(), open.resume());
                    }
                } else if (data[0] == '{') {
                    JsonNode root = json.readTree(data);
                    try (var scope = gateway.locks.peer(source.peerId())) {
                        if (gateway.peer(source.peerId()) != source) throw new IllegalStateException();
                        if (root.has("kind") && RemoteWebSocketHandler.validRelayClose(root)) {
                            gateway.relayClose(source, root.path("linkId").asText(), root.path("code").asText());
                        } else if (RemoteWebSocketHandler.validBase(root) && !"connect.request".equals(root.path("type").asText())
                            && !"connection.resume".equals(root.path("type").asText())) {
                            gateway.control(source, root);
                        } else throw new IllegalArgumentException();
                    }
                } else {
                    var frame = new BinaryWebSocketFrame(Unpooled.wrappedBuffer(data));
                    try {
                        var header = RemoteWebSocketHandler.relayHeader(frame.content());
                        if (header == null) throw new IllegalArgumentException();
                        gateway.relay(source, header.linkId(), header.sequence(), frame);
                    } finally { frame.release(); }
                }
            }

            @Override public void ended(RemotePipe pipe, int code) {
                try (var scope = gateway.locks.peer(source == null ? null : source.peerId())) {
                    if (source != null) gateway.closePeer(source, code, "ingress closed");
                }
            }
        };
    }

    private enum OutboundPhase { OPEN, STOPPED }

    private static final class OutboundState {
        private int pendingBytes;
        private int pendingFrames;
        private OutboundPhase phase = OutboundPhase.OPEN;
    }

    record Peer(String peerId, String role, Channel channel, EventExecutor executor,
                        String publicKey, RemotePeerIdentity identity, RemoteOwners.Route owner, RemotePipe inbound) {}

    private static final java.security.SecureRandom RANDOM = new java.security.SecureRandom();

    private static String frameId() {
        char[] alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ".toCharArray();
        byte[] bytes = new byte[26];
        RANDOM.nextBytes(bytes);
        StringBuilder value = new StringBuilder("rf_");
        for (byte element : bytes) value.append(alphabet[element & 31]);
        return value.toString();
    }
}
