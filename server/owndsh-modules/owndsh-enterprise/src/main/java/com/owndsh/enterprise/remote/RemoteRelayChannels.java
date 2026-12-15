package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.RemoteGatewayTransport.Peer;
import com.owndsh.enterprise.remote.RemoteRelayProof.Decision;
import com.owndsh.enterprise.remote.domain.RemoteTicketState;
import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.util.AttributeKey;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.util.concurrent.ConcurrentHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

import static com.owndsh.enterprise.remote.RemoteProtocol.*;

/**
 * An authenticated data pair stays on its original node across control handoffs.
 * Only the first attachment uses the host route. Subsequent frames are bound to
 * the sockets, original grant and monotonically increasing Noise counters.
 * Membership changes hold the device scope. Slow proof reads run outside it.
 */
final class RemoteRelayChannels {
    private static final AttributeKey<Endpoint> DATA = AttributeKey.valueOf(RemoteRelayChannels.class, "data");
    private final Map<String, Pair> pairs = new ConcurrentHashMap<>();
    private final RemoteGateway gateway;
    private final RemoteGatewayTransport transport;
    private final RemoteGatewayAuthorizer authority;
    private final JsonMapper json;
    private final LongSupplier nanos;

    RemoteRelayChannels(RemoteGateway gateway, RemoteGatewayTransport transport, RemoteGatewayAuthorizer authority,
                        JsonMapper json, LongSupplier nanos) {
        this.gateway = gateway;
        this.transport = transport;
        this.authority = authority;
        this.json = json;
        this.nanos = nanos;
    }

    record Open(UUID generation, RemotePeerIdentity identity, JsonNode payload) {}

    static boolean data(Channel channel) { return channel.attr(DATA).get() != null; }

    static String device(Channel channel) {
        var endpoint = channel.attr(DATA).get();
        return endpoint == null ? null : endpoint.deviceId;
    }

    private static boolean valid(JsonNode p) {
        return p.size() == 5 && PROTOCOL_SHA256.equals(p.path("protocolSha256").asText())
            && p.path("deviceId").isTextual() && DEVICE_ID.matcher(p.path("deviceId").asText()).matches()
            && LINK_ID.matcher(p.path("linkId").asText()).matches()
            && p.path("bindingId").isTextual() && p.path("bindingId").asText().length() == 36
            && ("host".equals(p.path("role").asText()) || "controller".equals(p.path("role").asText()));
    }

    void attach(ChannelHandlerContext context, JsonNode payload, RemoteMesh mesh) {
        Channel channel = context.channel();
        var identity = channel.attr(RemoteUpgradeAuthHandler.PEER_IDENTITY).get();
        var session = channel.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).get();
        if (!valid(payload) || channel.attr(RemoteWebSocketHandler.PEER_ID).get() != null || data(channel)) {
            transport.reject(channel, CLOSE_PROTOCOL_ERROR, "invalid relay attachment");
            return;
        }
        if (identity == null || session == null || !session.getAsBoolean()) {
            transport.reject(channel, CLOSE_AUTH_REQUIRED, "relay authorization failed");
            return;
        }
        var route = mesh == null ? null : mesh.owners.find(payload.path("deviceId").asText());
        if (mesh != null && route == null) {
            transport.reject(channel, CLOSE_SERVER_DRAINING, "relay unavailable");
            return;
        }
        var open = new Open(route == null ? null : route.generation(), identity, payload);
        var endpoint = new Endpoint(channel, null, payload.path("deviceId").asText());
        channel.attr(DATA).set(endpoint);
        if (route == null || mesh.owners.local(route)) {
            bind(endpoint, open);
        } else {
            var edge = new Edge(endpoint, open);
            endpoint.edge = edge;
            try {
                mesh.connectRelay(route, edge.pipe, open);
            } catch (RuntimeException failure) {
                endpoint.close(CLOSE_SERVER_DRAINING);
            }
        }
    }

    private void bind(Endpoint endpoint, Open open) {
        var p = open.payload();
        var link = gateway.link(p.path("linkId").asText());
        boolean host = "host".equals(p.path("role").asText());
        if (!valid(p) || link == null || !link.hostId.equals(endpoint.deviceId)
            || !link.acceptsBinding(host, p.path("bindingId").asText())) {
            endpoint.close(CLOSE_PROTOCOL_ERROR);
            return;
        }
        Peer original = gateway.peer(host ? link.hostId : link.controllerId);
        Peer owner = gateway.peer(link.hostId);
        if (original == null || owner == null || !original.identity().equals(open.identity())
            || !java.util.Objects.equals(open.generation(), owner.owner() == null ? null : owner.owner().generation())
            || !transport.open(original) || !transport.open(owner)) {
            endpoint.close(CLOSE_AUTH_REQUIRED);
            return;
        }
        Pair pair = pairs.get(link.linkId);
        if (pair == null) {
            pair = new Pair(link.ticket);
            pairs.put(link.linkId, pair);
            owner.executor().schedule(pair::check, 1, TimeUnit.SECONDS);
        }
        if (host ? pair.host != null : pair.controller != null) {
            endpoint.close(CLOSE_PROTOCOL_ERROR);
            return;
        }
        endpoint.peer = new Peer(original.peerId(), original.role(), endpoint.channel, owner.executor(),
            original.publicKey(), original.identity(), null, endpoint.inbound);
        endpoint.pair = pair;
        if (host) pair.host = endpoint;
        else pair.controller = endpoint;
        if (pair.host != null && pair.controller != null) pair.activate(link);
    }

    void receive(Channel channel, BinaryWebSocketFrame frame) {
        var endpoint = channel.attr(DATA).get();
        if (endpoint.edge != null) endpoint.edge.forward(ByteBufUtil.getBytes(frame.content()), false);
        else endpoint.receive(frame);
    }

    void closed(Channel channel) {
        var endpoint = channel.attr(DATA).get();
        if (endpoint != null) endpoint.lost();
    }

    void terminal(String linkId, String reason) {
        var pair = pairs.get(linkId);
        if (pair != null) pair.finish(CLOSE_NORMAL, reason);
    }

    void drain() {
        for (var pair : java.util.List.copyOf(pairs.values())) pair.finish(CLOSE_SERVER_DRAINING, null);
    }

    private final class Pair {
        final RemoteTicketState grant;
        final RemoteRelayProof proof = new RemoteRelayProof();
        final long started = nanos.getAsLong();
        Endpoint host;
        Endpoint controller;
        volatile boolean active;
        boolean refreshing;

        Pair(RemoteTicketState grant) { this.grant = grant; }
        boolean current() { return pairs.get(grant.linkId()) == this; }

        // An attachment only reserves its own role. No packet or local carrier
        // is admitted until the owner has committed a lease for this exact pair.
        void activate(RemoteGatewayLink link) {
            try {
                if (!transport.open(host.peer) || !transport.open(controller.peer)
                    || !gateway.sessionActive(host.peer) || !gateway.sessionActive(controller.peer)
                    || !gateway.activateRelay(link) || !current()) {
                    abortPending();
                    return;
                }
                active = true;
                var ready = transport.rootFrame("relay.ready", json.createObjectNode().put("linkId", link.linkId)
                    .put("leaseId", link.leaseId).put("expiresAt", link.leaseExpiresAt.toEpochMilli()));
                controller.text(ready);
                if (current()) host.text(ready);
                refresh();
            } catch (RuntimeException failure) {
                gateway.closeLink(link, "ENT_REMOTE_UNAVAILABLE");
                throw failure;
            }
        }

        void abortPending() {
            if (!current()) return;
            var link = gateway.link(grant.linkId());
            if (link != null && link.ticket == grant) gateway.closeLink(link, "ENT_REMOTE_UNAVAILABLE");
            else finish(CLOSE_SERVER_DRAINING, null);
        }

        void check() {
            try (var scope = gateway.locks.peer(grant.deviceId())) {
                if (!current()) return;
                if (!active && nanos.getAsLong() - started >= TimeUnit.SECONDS.toNanos(10)) {
                    abortPending();
                    return;
                }
                (host != null ? host : controller).peer.executor().schedule(this::check, 1, TimeUnit.SECONDS);
                if (!active) return;
            }
            authorized(() -> {}, false);
        }

        private Decision verify() {
            if (!gateway.sessionActive(host.peer)) return new Decision(host.peer, false);
            if (!gateway.sessionActive(controller.peer)) return new Decision(controller.peer, false);
            long millis = authority.relayLifetime(new RemoteGatewayAuthorizer.RelayAccess(
                grant, host.peer.identity(), controller.peer.identity()));
            return new Decision(null, millis > 0, TimeUnit.MILLISECONDS.toNanos(millis));
        }

        // Called under the device scope. Only queue one read per active pair.
        void refresh() {
            if (refreshing || !current()) return;
            refreshing = true;
            host.peer.executor().execute(() -> {
                try (var scope = gateway.locks.peer(grant.deviceId())) {
                    if (!current()) return;
                }
                try { authorized(() -> {}, true); }
                finally { try (var scope = gateway.locks.peer(grant.deviceId())) { refreshing = false; } }
            });
        }

        void authorized(Runnable action, boolean refresh) {
            proof.dispatch(gateway, host.peer, controller.peer, grant.linkId(), nanos, this::verify, result -> {
                if (!current()) return;
                if (!transport.open(host.peer) || !transport.open(controller.peer)) finish(CLOSE_SERVER_DRAINING, null);
                else if (!result.active()) finish(CLOSE_AUTH_UNAVAILABLE, null);
                else action.run();
            }, failure -> finish(CLOSE_AUTH_UNAVAILABLE, null), refresh);
        }

        void finish(int code, String reason) {
            if (!pairs.remove(grant.linkId(), this)) return;
            for (var end : new Endpoint[]{host, controller}) {
                if (end == null) continue;
                if (reason != null) end.text(json.createObjectNode().put("v", VERSION).put("kind", "close")
                    .put("linkId", grant.linkId()).put("seq", 0).put("code", reason));
                end.close(code);
            }
        }
    }

    private final class Endpoint {
        final String deviceId;
        final Channel channel;
        final RemotePipe inbound;
        Edge edge;
        Peer peer;
        Pair pair;
        long sequence;

        Endpoint(Channel channel, RemotePipe inbound, String deviceId) {
            this.channel = channel;
            this.inbound = inbound;
            this.deviceId = deviceId;
        }

        void text(JsonNode message) {
            if (inbound == null) transport.send(channel, message);
            else if (!inbound.send(json.writeValueAsBytes(message))) lost();
        }

        void receive(BinaryWebSocketFrame frame) {
            var header = RemoteWebSocketHandler.relayHeader(frame.content());
            // The volatile activation publishes both immutable endpoint
            // bindings. The authorization callback rechecks membership under
            // the device scope immediately before it advances the sequence.
            if (pair == null || !pair.active || !pair.current() || header == null
                || !pair.grant.linkId().equals(header.linkId())) {
                try (var scope = gateway.locks.peer(deviceId)) { close(CLOSE_PROTOCOL_ERROR); }
                return;
            }
            pair.authorized(() -> {
                if (header.sequence() != sequence++) {
                    pair.finish(CLOSE_PROTOCOL_ERROR, "ENT_REMOTE_PROTOCOL_ERROR");
                    return;
                }
                var other = this == pair.host ? pair.controller : pair.host;
                if (other.inbound == null) transport.send(other.channel, frame.retain());
                else if (!other.inbound.send(ByteBufUtil.getBytes(frame.content()))) lost();
                if (pair.proof.refreshDue(nanos.getAsLong())) pair.refresh();
            }, false);
        }

        void lost() {
            if (edge != null) edge.pipe.stop(CLOSE_SERVER_DRAINING);
            if (pair != null) {
                if (pair.active) pair.finish(CLOSE_SERVER_DRAINING, null);
                else pair.abortPending();
            }
        }

        void close(int code) {
            if (inbound != null) inbound.stop(code);
            else transport.reject(channel, code, "relay closed");
        }
    }

    // An ingress only validates its own login. The original host owner checks
    // both identities, the live grant and sequence before forwarding a frame.
    private final class Edge implements RemotePipe.Receiver {
        final RemotePipe pipe = new RemotePipe(this);
        final RemoteRelayProof proof = new RemoteRelayProof();
        final Endpoint endpoint;
        final Peer peer;

        Edge(Endpoint endpoint, Open open) {
            this.endpoint = endpoint;
            peer = new Peer(endpoint.deviceId, open.payload().path("role").asText(),
                endpoint.channel, endpoint.channel.eventLoop(), null, open.identity(), null, null);
        }

        @Override public void receive(RemotePipe pipe, byte[] data) { forward(data, true); }

        void forward(byte[] data, boolean outbound) {
            proof.dispatch(gateway, null, peer, null, nanos, () -> {
                var session = peer.channel().attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).get();
                return new Decision(peer, session != null && session.getAsBoolean());
            }, result -> {
                if (!transport.open(peer) || !pipe.active()) return;
                if (!result.active()) endpoint.close(CLOSE_AUTH_UNAVAILABLE);
                else if (outbound) transport.send(peer.channel(), data[0] == '{'
                    ? new TextWebSocketFrame(Unpooled.wrappedBuffer(data)) : new BinaryWebSocketFrame(Unpooled.wrappedBuffer(data)));
                else if (!pipe.send(data)) endpoint.close(CLOSE_SERVER_DRAINING);
            }, failure -> endpoint.close(CLOSE_AUTH_UNAVAILABLE));
        }

        @Override public void ended(RemotePipe pipe, int code) {
            try (var scope = gateway.locks.peer(endpoint.deviceId)) { endpoint.close(code); }
        }
    }

    RemotePipe.Receiver inbound() {
        return new RemotePipe.Receiver() {
            private Endpoint source;
            @Override public void receive(RemotePipe pipe, byte[] data) {
                if (source == null) {
                    var open = json.readValue(data, Open.class);
                    try (var scope = gateway.locks.peer(open.payload().path("deviceId").asText())) {
                        if (!pipe.active()) return;
                        source = new Endpoint(null, pipe, open.payload().path("deviceId").asText());
                        bind(source, open);
                    }
                } else {
                    var frame = new BinaryWebSocketFrame(Unpooled.wrappedBuffer(data));
                    try { source.receive(frame); }
                    finally { frame.release(); }
                }
            }

            @Override public void ended(RemotePipe pipe, int code) {
                try (var scope = gateway.locks.peer(source == null ? null : source.deviceId)) { if (source != null) source.lost(); }
            }
        };
    }
}
