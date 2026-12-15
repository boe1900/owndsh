package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.RemoteGatewayAuthorization.LinkCheck;
import com.owndsh.enterprise.remote.RemoteGatewayLink.LinkState;
import com.owndsh.enterprise.remote.RemoteGatewayTransport.Peer;
import com.owndsh.enterprise.remote.domain.RemoteTicketState;
import com.owndsh.enterprise.remote.domain.RemoteControlException;
import io.netty.buffer.ByteBufUtil;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.util.AttributeKey;
import io.netty.util.concurrent.EventExecutor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import tools.jackson.databind.json.JsonMapper;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ConcurrentHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

public final class RemoteGateway {
    private static final Logger LOG = LoggerFactory.getLogger(RemoteGateway.class);
    private static final AttributeKey<Boolean> AWAITING_PRESENCE = AttributeKey.valueOf(RemoteGateway.class, "awaitingPresence");
    private final JsonMapper json;
    private final RemoteGatewayAuthorizer authorizer;
    private final Clock clock;
    private volatile RemoteMesh mesh;
    private final RemoteGatewayTransport transport;
    private final RemoteGatewayAuthorization authorization;
    final RemoteRelayChannels relays;
    private final Map<String, Peer> peers = new ConcurrentHashMap<>();
    private final Map<String, RemoteGatewayLink> links = new ConcurrentHashMap<>();
    // A device has at most one active link. Periodic checks must not scan every link.
    private final Map<String, RemoteGatewayLink> byPeer = new ConcurrentHashMap<>();
    final RemoteGatewayLocks locks = new RemoteGatewayLocks(byPeer);
    private boolean draining;

    static String key(Channel channel) {
        String id = channel.attr(RemoteWebSocketHandler.PEER_ID).get();
        return id != null ? id : RemoteRelayChannels.device(channel);
    }

    private RemoteGatewayLocks.Scope command(String peerId, JsonNode root) {
        String type = root.path("type").asText();
        if (peerId != null && ("connect.request".equals(type) || "connection.resume".equals(type))) {
            var payload = root.path("payload");
            return locks.connect(peerId, payload.path("deviceId").asText(), payload.path("linkId").asText());
        }
        return locks.peer(peerId);
    }

    public RemoteGateway(JsonMapper json, RemoteGatewayAuthorizer authorizer) {
        this(json, authorizer, Clock.systemUTC());
    }

    RemoteGateway(JsonMapper json, RemoteGatewayAuthorizer authorizer, Clock clock) {
        this(json, authorizer, clock, System::nanoTime);
    }

    RemoteGateway(JsonMapper json, RemoteGatewayAuthorizer authorizer, Clock clock, LongSupplier nanos) {
        this.json = Objects.requireNonNull(json, "json");
        this.authorizer = Objects.requireNonNull(authorizer, "authorizer");
        this.clock = Objects.requireNonNull(clock, "clock");
        this.transport = new RemoteGatewayTransport(this, json, clock);
        this.relays = new RemoteRelayChannels(this, transport, authorizer, json, nanos);
        this.authorization = new RemoteGatewayAuthorization(this, transport, authorizer, clock, nanos);
    }

    void cluster(RemoteMesh mesh) { this.mesh = mesh; }

    void accepting() {
        try (var scope = locks.exclusive()) { draining = false; }
    }

    void drain() {
        try (var scope = locks.exclusive()) {
            draining = true;
            for (RemoteGatewayLink link : java.util.List.copyOf(links.values())) closeLink(link, authorization.disconnectCode(link, null));
            relays.drain();
            transport.drain();
        }
    }

    public Optional<String> currentConnection(String deviceId) {
        if (mesh == null) return localConnection(deviceId);
        var route = mesh.owners.find(deviceId);
        return route == null ? Optional.empty()
            : Optional.ofNullable(mesh.request(route, RemoteMesh.Action.CURRENT, deviceId, null));
    }

    public void disconnect(String deviceId, String expectedLinkId) {
        if (mesh == null) {
            localDisconnect(deviceId, expectedLinkId);
            return;
        }
        var route = mesh.owners.find(deviceId);
        if (route != null) mesh.request(route, RemoteMesh.Action.DISCONNECT, deviceId, expectedLinkId);
    }

    public void closeRevokedLink(String deviceId, String linkId) {
        if (mesh == null) {
            closeRevokedLink(linkId);
            return;
        }
        try {
            var route = mesh.owners.find(deviceId);
            if (route != null) mesh.request(route, RemoteMesh.Action.REVOKE, deviceId, linkId);
        } catch (RuntimeException unavailable) {
            // The durable revoke has already succeeded. Owner rechecks every second.
            LOG.warn("Remote lease revoked, immediate close notification unavailable");
        }
    }

    String localCommand(RemoteMesh.Command command) {
        try (var scope = locks.peer(command.device())) {
            var host = peers.get(command.device());
            if (host == null || host.owner() == null || !host.owner().generation().equals(command.generation())
                || !host.owner().equals(mesh.owners.find(command.device()))) {
                throw new RemoteControlException("ENT_REMOTE_UNAVAILABLE");
            }
            switch (command.action()) {
                case CURRENT -> { return localConnection(command.device()).orElse(null); }
                case DISCONNECT -> localDisconnect(command.device(), command.link());
                case REVOKE -> hostLink(command.device()).filter(l -> l.linkId.equals(command.link()))
                    .ifPresent(link -> closeRevokedLink(link.linkId));
            }
            return null;
        }
    }

    private Optional<String> localConnection(String deviceId) {
        try (var scope = locks.peer(deviceId)) {
            return hostLink(deviceId).map(link -> link.linkId);
        }
    }

    private void localDisconnect(String deviceId, String expectedLinkId) {
        try (var scope = locks.peer(deviceId)) {
            RemoteGatewayLink current = hostLink(deviceId).orElse(null);
            if (current == null) return;
            if (!current.linkId.equals(expectedLinkId)) throw new RemoteControlException("ENT_REMOTE_BUSY");
            try {
                authorizer.revokeLink(current.linkId);
            } finally {
                closeLink(current, "ENT_REMOTE_TAKEN_OVER");
            }
        }
    }

    public void closeRevokedLink(String linkId) {
        var link = links.get(linkId);
        if (link == null) return;
        try (var scope = locks.peer(link.hostId)) {
            closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
        }
    }

    private Optional<RemoteGatewayLink> hostLink(String deviceId) {
        return Optional.ofNullable(byPeer.get(deviceId)).filter(link -> link.hostId.equals(deviceId));
    }

    void attachRelay(ChannelHandlerContext context, JsonNode payload) {
        try (var scope = locks.peer(payload.path("deviceId").asText())) {
            if (draining) transport.reject(context.channel(), RemoteProtocol.CLOSE_SERVER_DRAINING, "server draining");
            else relays.attach(context, payload, mesh);
        }
    }

    void hello(Channel channel, JsonNode root, EventExecutor timers) {
        try (var scope = locks.peer(root.path("payload").path("deviceId").asText())) {
            if (draining) {
                transport.reject(channel, RemoteProtocol.CLOSE_SERVER_DRAINING, "server draining");
                return;
            }
            JsonNode payload = root.path("payload");
            String peerId = payload.path("deviceId").asText();
            String role = payload.path("role").asText();
            String publicKey = payload.path("publicKey").asText(null);
            RemotePeerIdentity identity = channel.attr(RemoteUpgradeAuthHandler.PEER_IDENTITY).get();
            if (channel.attr(RemoteWebSocketHandler.PEER_ID).get() != null) {
                transport.reject(channel, RemoteProtocol.CLOSE_PROTOCOL_ERROR, "hello already accepted");
                return;
            }
            if (!authorization.sessionActive(channel) || !authorizer.authorizePeer(identity, role, peerId, publicKey)) {
                transport.reject(channel, RemoteProtocol.CLOSE_AUTH_REQUIRED, "peer identity is not authorized");
                return;
            }
            if (!channel.isActive() || RemoteWebSocketHandler.closing(channel)) return;
            Peer previous = peers.get(peerId);
            if (previous != null) {
                if ("host".equals(role)) channel.attr(AWAITING_PRESENCE).set(true);
                closePeer(previous, RemoteProtocol.CLOSE_NORMAL, "peer replaced", true);
            }
            var owner = mesh != null && "host".equals(role) ? mesh.owners.claim(peerId) : null;
            if (owner != null) channel.attr(AWAITING_PRESENCE).set(true);
            Peer peer = new Peer(peerId, role, channel, timers, publicKey, identity, owner, null);
            peers.put(peerId, peer);
            channel.attr(RemoteWebSocketHandler.PEER_ID).set(peerId);
            transport.send(channel, helloAck(root));
            authorization.scheduleCheck(peer);
        }
    }

    public void control(ChannelHandlerContext context, JsonNode root) {
        try (var scope = command(key(context.channel()), root)) {
            Peer peer = registeredPeer(context.channel());
            if (peer == null) return;
            RemotePipe pipe = transport.bridge(peer);
            if (pipe != null) {
                if (authorization.activePeer(peer)) transport.forward(peer, pipe, json.writeValueAsBytes(root));
                return;
            }
            control(peer, root);
        }
    }

    void control(Peer peer, JsonNode root) {
        switch (root.path("type").asText()) {
            case "presence.update" -> {
                if (authorization.activePeer(peer)) presence(peer, root.path("payload"));
            }
            case "connect.request", "connection.resume" -> {
                if (authorization.activePeer(peer)) connectRequest(peer, root.path("payload"), "connection.resume".equals(root.path("type").asText()));
            }
            case "connection.resume.accept" -> acceptResume(peer, root);
            case "connect.accept", "connect.reject", "error" -> routeLinkFrame(peer, root);
            case "connection.lease.acquire" -> acquireLease(peer, root);
            case "connection.lease.renew" -> renewLease(peer, root);
            case "connection.lease.release" -> {
                if (authorization.activePeer(peer)) releaseLease(peer, root);
            }
            default -> {
                if (authorization.activePeer(peer)) transport.reject(peer, RemoteProtocol.CLOSE_PROTOCOL_ERROR, "unsupported control frame");
            }
        }
    }

    void relayClose(Channel channel, String linkId, String code) {
        try (var scope = locks.peer(key(channel))) {
            Peer peer = registeredPeer(channel);
            if (peer == null) return;
            RemotePipe pipe = transport.bridge(peer);
            if (pipe != null) {
                if (authorization.activePeer(peer)) transport.forward(peer, pipe, json.writeValueAsBytes(json.createObjectNode()
                    .put("kind", "close").put("linkId", linkId).put("code", code).put("seq", 0).put("v", 1)));
                return;
            }
            relayClose(peer, linkId, code);
        }
    }

    void relayClose(Peer peer, String linkId, String code) {
        if (!links.containsKey(linkId) || !authorization.activePeer(peer)) return;
        RemoteGatewayLink link = ownedLink(peer, linkId);
        if (link == null) return;
        if ("ENT_REMOTE_DIRECT_LOST".equals(code) && !authorizer.relayOnly()
            && link.state == LinkState.LEASED && link.hostId.equals(peer.peerId())) {
            if (authorization.validateLink(link)) closeLink(link, "ENT_REMOTE_DIRECT_LOST");
        } else {
            closeLink(link, "ENT_REMOTE_CLOSED");
        }
    }

    void relay(Channel channel, String linkId, long sequence, BinaryWebSocketFrame frame) {
        Peer peer;
        RemotePipe pipe;
        try (var scope = locks.peer(key(channel))) {
            peer = registeredPeer(channel);
            if (peer == null) return;
            pipe = transport.bridge(peer);
        }
        if (pipe != null) {
            ingress(peer, pipe, true, () -> transport.forward(peer, pipe, ByteBufUtil.getBytes(frame.content())));
            return;
        }
        relay(peer, linkId, sequence, frame);
    }

    void relay(Peer peer, String linkId, long sequence, BinaryWebSocketFrame frame) {
        RemoteGatewayLink link;
        LinkCheck check;
        try (var scope = locks.peer(peer.peerId())) {
            if (peers.get(peer.peerId()) != peer) return;
            link = links.get(linkId);
            if (link == null) return;
            if (link.has(peer.peerId()) && (link.bindings != null || link.resumeGrant != null)) {
                // The new control route has no relay cipher or sequence state.
                closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
                return;
            }
            if (!link.has(peer.peerId()) || link.state != LinkState.LEASED) {
                if (!authorization.activePeer(peer)) return;
                RemoteGatewayLink owned = ownedLink(peer, linkId);
                if (owned != null) closeLink(owned, "ENT_REMOTE_LEASE_EXPIRED");
                return;
            }
            check = authorization.linkCheck(link);
            if (check == null) return;
        }

        authorization.relay(check, peer, () -> {
            if (sequence != link.nextSequence.get(peer.peerId())) {
                closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
                return;
            }
            Peer target = peer == check.host() ? check.controller() : check.host();
            link.nextSequence.put(peer.peerId(), sequence + 1);
            // The inbound handler releases its reference when this method returns.
            transport.send(target, frame.retain());
        });
    }

    public void channelClosed(Channel channel) {
        try (var scope = locks.peer(key(channel))) {
            transport.stop(channel);
            relays.closed(channel);
            String peerId = channel.attr(RemoteWebSocketHandler.PEER_ID).get();
            Peer current = peer(peerId);
            if (current != null && current.channel() == channel) {
                boolean lost = !RemoteWebSocketHandler.closing(channel);
                RemoteGatewayLink link = byPeer.get(peerId);
                String code = lost && link != null ? authorization.disconnectCode(link, current) : "ENT_REMOTE_CLOSED";
                peers.remove(peerId);
                transport.stopBridge(current, lost);
                try {
                    if (link != null) closeLink(link, code);
                } finally {
                    cleanupPresence(current, false);
                }
            }
        }
    }

    void connectRequest(Peer controller, JsonNode payload, boolean resume) {
        if (draining) {
            transport.reject(controller, RemoteProtocol.CLOSE_SERVER_DRAINING, "server draining");
            return;
        }
        String linkId = payload.path("linkId").asText();
        String deviceId = payload.path("deviceId").asText();
        String controllerId = payload.path("controllerId").asText();
        if (!"controller".equals(controller.role()) || !controller.peerId().equals(controllerId)
            || !RemoteProtocol.LINK_ID.matcher(linkId).matches()) {
            transport.reject(controller, RemoteProtocol.CLOSE_PROTOCOL_ERROR, "controller identity does not match");
            return;
        }
        if (!resume && (!RemoteGatewayLink.validHandshake(payload, 96)
            || payload.has("splitRelay") && !(payload.path("splitRelay").isBoolean() && payload.path("splitRelay").asBoolean()))) {
            transport.reject(controller, RemoteProtocol.CLOSE_PROTOCOL_ERROR, "invalid connection request");
            return;
        }
        if (resume && (payload.size() != 4 || !payload.path("deviceId").isTextual()
            || !RemoteProtocol.DEVICE_ID.matcher(deviceId).matches() || !payload.path("leaseId").isTextual()
            || payload.path("leaseId").asText().length() < 16 || payload.path("leaseId").asText().length() > 128)) {
            transport.reject(controller, RemoteProtocol.CLOSE_PROTOCOL_ERROR, "invalid resume request");
            return;
        }
        if (mesh != null && controller.inbound() == null && RemoteProtocol.DEVICE_ID.matcher(deviceId).matches()) {
            var route = mesh.owners.find(deviceId);
            if (route != null && !mesh.owners.local(route)) {
                if (byPeer.containsKey(controller.peerId())) {
                    transport.sendError(controller, "ENT_REMOTE_BUSY", "peer already has a link", true);
                } else transport.startBridge(mesh, controller, payload, route, resume);
                return;
            }
        }
        Peer host = peers.get(deviceId);
        if (host == null || !"host".equals(host.role()) || Boolean.TRUE.equals(host.channel().attr(AWAITING_PRESENCE).get())
            || !RemoteProtocol.isPublicKey(host.publicKey()) || !authorization.activePeer(host)) {
            transport.sendError(controller, "ENT_REMOTE_UNAVAILABLE", "host is offline", true);
            return;
        }
        if (links.containsKey(linkId) || byPeer.containsKey(host.peerId()) || byPeer.containsKey(controller.peerId())) {
            transport.sendError(controller, "ENT_REMOTE_BUSY", "peer already has a link", true);
            return;
        }
        if (resume) {
            String leaseId = payload.path("leaseId").asText();
            var grant = authorizer.resumeGrant(linkId, leaseId, deviceId, host.publicKey(),
                controllerId, controller.publicKey(), controller.identity());
            if (grant.isEmpty() || !host.identity().tenantId().equals(grant.get().tenantId())
                || host.identity().actorId() != grant.get().actorId()) {
                transport.sendError(controller, "ENT_REMOTE_LEASE_EXPIRED", "lease cannot be resumed", false);
                return;
            }
            RemoteGatewayLink link = new RemoteGatewayLink(linkId, grant.get().tenantId(), deviceId, controllerId, clock.instant().plusSeconds(5));
            link.resumeGrant = grant.get();
            link.leaseId = leaseId;
            link.state = LinkState.RESUMING;
            register(link, host, transport.rootFrame("connection.resume", payload));
            return;
        }
        Optional<RemoteTicketState> grant = authorizer.consumeTicket(payload.path("ticket").asText(), linkId,
            deviceId, controllerId, controller.publicKey(), controller.identity());
        if (grant.isEmpty() || !host.publicKey().equals(grant.get().hostPublicKey())) {
            transport.sendError(controller, "ENT_AUTH_REQUIRED", "ticket is invalid or expired", false);
            return;
        }
        RemoteTicketState ticket = grant.get();
        ObjectNode verified = json.createObjectNode()
            .put("linkId", linkId).put("deviceId", deviceId).put("controllerId", controllerId)
            .put("ticket", payload.path("ticket").asText())
            .put("handshake", payload.path("handshake").asText())
            .put("controllerPublicKey", ticket.controllerPublicKey())
            .put("hostPublicKey", ticket.hostPublicKey());
        verified.set("iceServers", authorizer.relayOnly() ? json.createArrayNode() : json.valueToTree(authorizer.iceServers(ticket)));
        RemoteGatewayLink link = new RemoteGatewayLink(linkId, ticket.tenantId(), host.peerId(), controller.peerId(), ticket.expiresAt());
        link.ticket = ticket;
        if (payload.path("splitRelay").asBoolean(false)) {
            link.bindings = new RemoteGatewayLink.Bindings();
            verified.put("splitRelay", true).put("bindingId", link.bindings.host());
        }
        register(link, host, transport.rootFrame("connect.request", verified));
    }

    private void register(RemoteGatewayLink link, Peer host, JsonNode request) {
        links.put(link.linkId, link);
        byPeer.put(link.hostId, link);
        byPeer.put(link.controllerId, link);
        transport.send(host, request);
        scheduleDeadline(link, link.ticketExpiresAt);
    }

    private void acceptResume(Peer host, JsonNode root) {
        RemoteGatewayLink link = authorizedControlLink(host, root);
        if (link == null) return;
        JsonNode payload = root.path("payload");
        if (link.state != LinkState.RESUMING || !link.hostId.equals(host.peerId())
            || payload.size() != 2 || !payload.path("leaseId").isTextual() || !link.leaseId.equals(payload.path("leaseId").asText())) {
            closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
            return;
        }
        String previous = link.leaseId;
        String next = UUID.randomUUID().toString();
        java.util.function.Supplier<Optional<Instant>> rotate = () -> authorizer.rotateLease(
            link.resumeGrant, previous, next, RemoteProtocol.LEASE_TTL_SECONDS);
        var expires = host.owner() == null ? rotate.get() : mesh.owners.ifCurrent(link.hostId, host.owner(), rotate);
        if (expires.isEmpty()) {
            closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
            return;
        }
        link.leaseId = next;
        link.leaseExpiresAt = expires.get();
        link.state = LinkState.LEASED;
        broadcastLease(link, transport.rootFrame("connection.resumed", json.createObjectNode().put("linkId", link.linkId)
            .put("leaseId", previous).put("nextLeaseId", next)));
        scheduleDeadline(link, link.leaseExpiresAt);
    }

    private void routeLinkFrame(Peer source, JsonNode root) {
        RemoteGatewayLink link = authorizedControlLink(source, root);
        if (link == null) return;
        Peer target = peers.get(link.otherId(source.peerId()));
        if (target == null || !transport.open(target)) {
            closeLink(link, "ENT_REMOTE_UNAVAILABLE");
            return;
        }
        String type = root.path("type").asText();
        boolean host = source.peerId().equals(link.hostId);
        if (!link.permits(type, host, root.path("payload"))) {
            closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
            return;
        }
        if ("connect.reject".equals(type) || "error".equals(type)) {
            transport.send(target, root);
            closeLink(link, "ENT_REMOTE_CLOSED");
            return;
        }
        link.state = LinkState.HANDSHAKE_EXCHANGED;
        ObjectNode accepted = json.createObjectNode().put("linkId", link.linkId)
            .put("handshake", root.path("payload").path("handshake").asText())
            .put("expiresAt", link.ticketExpiresAt.toEpochMilli());
        if (link.bindings != null) accepted.put("bindingId", link.bindings.controller());
        transport.send(target, transport.rootFrame("connect.accept", accepted));
    }

    private void acquireLease(Peer source, JsonNode root) {
        RemoteGatewayLink link = authorizedControlLink(source, root);
        if (link == null) return;
        String leaseId = root.path("payload").path("leaseId").asText();
        if (link.bindings != null || !source.peerId().equals(link.controllerId) || link.state != LinkState.HANDSHAKE_EXCHANGED) {
            closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
            return;
        }
        if (activateLease(link, leaseId, null)) broadcastLease(link, root);
    }

    // Called with both data endpoints present, on the host owner only.
    boolean activateRelay(RemoteGatewayLink link) {
        if (links.get(link.linkId) != link || link.bindings == null || link.state != LinkState.HANDSHAKE_EXCHANGED
            || !link.ticketExpiresAt.isAfter(clock.instant())) return false;
        var check = authorization.linkCheck(link);
        return check != null && sessionActive(check.host()) && sessionActive(check.controller())
            && activateLease(link, UUID.randomUUID().toString(), check.access());
    }

    private boolean activateLease(RemoteGatewayLink link, String leaseId, RemoteGatewayAuthorizer.RelayAccess access) {
        Peer host = peers.get(link.hostId);
        java.util.function.Supplier<Optional<Instant>> acquire = () -> access == null
            ? authorizer.acquireLease(link.linkId, leaseId, RemoteProtocol.LEASE_TTL_SECONDS)
            : authorizer.acquireRelayLease(access, leaseId, RemoteProtocol.LEASE_TTL_SECONDS);
        var expires = host.owner() == null ? acquire.get() : mesh.owners.ifCurrent(link.hostId, host.owner(), acquire);
        if (expires.isEmpty()) {
            closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
            return false;
        }
        link.leaseId = leaseId;
        link.leaseExpiresAt = expires.get();
        link.state = LinkState.LEASED;
        scheduleDeadline(link, link.leaseExpiresAt);
        authorizer.onLinkEstablished(link.tenantId, link.hostId, link.linkId);
        return true;
    }

    private void renewLease(Peer source, JsonNode root) {
        RemoteGatewayLink link = authorizedControlLink(source, root);
        if (link == null) return;
        String leaseId = root.path("payload").path("leaseId").asText();
        if (link.staleLease(source.peerId(), leaseId)) return;
        if (!source.peerId().equals(link.controllerId) || link.state != LinkState.LEASED || !leaseId.equals(link.leaseId)) {
            closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
            return;
        }
        Instant expiresAt = clock.instant().plusSeconds(RemoteProtocol.LEASE_TTL_SECONDS);
        if (!authorizer.renewLease(link.linkId, leaseId, RemoteProtocol.LEASE_TTL_SECONDS)) {
            closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
            return;
        }
        link.leaseExpiresAt = expiresAt;
        broadcastLease(link, root);
    }

    private void releaseLease(Peer source, JsonNode root) {
        RemoteGatewayLink link = ownedLink(source, root.path("payload").path("linkId").asText());
        if (link == null) return;
        if (link.staleLease(source.peerId(), root.path("payload").path("leaseId").asText())) return;
        if (!source.peerId().equals(link.controllerId) || link.leaseId == null
            || !link.leaseId.equals(root.path("payload").path("leaseId").asText())) {
            closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
            return;
        }
        closeLink(link, "ENT_REMOTE_CLOSED");
    }

    private void broadcastLease(RemoteGatewayLink link, JsonNode root) {
        ObjectNode frame = (ObjectNode) root.deepCopy();
        ((ObjectNode) frame.path("payload")).put("expiresAt", link.leaseExpiresAt.toEpochMilli());
        Peer host = peers.get(link.hostId);
        Peer controller = peers.get(link.controllerId);
        for (Peer peer : new Peer[]{host, controller}) {
            if (links.get(link.linkId) != link) return;
            if (peer != null && peers.get(peer.peerId()) == peer) transport.send(peer, frame);
        }
    }

    private void presence(Peer source, JsonNode payload) {
        if (!"host".equals(source.role())) {
            transport.reject(source, RemoteProtocol.CLOSE_PROTOCOL_ERROR, "only host can publish presence");
            return;
        }
        java.util.function.Supplier<Boolean> publish = () -> authorizer.onPresence(source.peerId(), source.publicKey(),
            payload.path("state").asText(), payload.path("remoteEnabled").asBoolean(false),
            payload.path("capabilities").toString(), clock.millis());
        if (source.owner() == null ? publish.get() : mesh.owners.publish(source.peerId(), source.owner(), publish)) {
            source.channel().attr(AWAITING_PRESENCE).set(null);
        }
    }

    private Peer registeredPeer(Channel channel) {
        Peer peer = peer(channel.attr(RemoteWebSocketHandler.PEER_ID).get());
        if (peer == null || peer.channel() != channel) {
            transport.reject(channel, RemoteProtocol.CLOSE_AUTH_REQUIRED, "hello is required");
            return null;
        }
        return peer;
    }

    private RemoteGatewayLink ownedLink(Peer peer, String linkId) {
        RemoteGatewayLink link = links.get(linkId);
        if (link == null) return null;
        if (!link.has(peer.peerId())) {
            transport.sendError(peer, "ENT_REMOTE_LINK_NOT_FOUND", "link is not active", false);
            return null;
        }
        return link;
    }

    private RemoteGatewayLink authorizedControlLink(Peer peer, JsonNode root) {
        String linkId = root.path("payload").path("linkId").asText();
        RemoteGatewayLink link = links.get(linkId);
        if (link == null) return null;
        if (!link.has(peer.peerId())) {
            if (authorization.activePeer(peer)) ownedLink(peer, linkId);
            return null;
        }
        return authorization.validateLink(link) ? link : null;
    }

    private void scheduleDeadline(RemoteGatewayLink link, Instant deadline) {
        if (links.get(link.linkId) != link) return;
        Peer controller = peers.get(link.controllerId);
        if (controller == null) return;
        if (link.deadlineTask != null) link.deadlineTask.cancel(false);
        link.deadlineTask = controller.executor().schedule(() -> checkDeadline(link),
            Math.max(1, Duration.between(clock.instant(), deadline).toMillis()), TimeUnit.MILLISECONDS);
    }

    private void checkDeadline(RemoteGatewayLink link) {
        try (var scope = locks.peer(link.hostId)) {
            if (links.get(link.linkId) != link) return;
            Instant deadline = link.deadline();
            if (deadline.isAfter(clock.instant())) scheduleDeadline(link, deadline);
            else closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
        }
    }

    private ObjectNode helloAck(JsonNode root) {
        ObjectNode payload = json.createObjectNode().put("peerRole", root.path("payload").path("role").asText())
            .put("protocolSha256", RemoteProtocol.PROTOCOL_SHA256).put("serverTime", clock.millis())
            .put("relayOnly", authorizer.relayOnly()).put("splitRelay", true);
        return transport.rootFrame("hello.ack", payload).put("id", root.path("id").asText());
    }

    void closePeer(Peer peer, int code, String reason) {
        closePeer(peer, code, reason, false);
    }

    private void closePeer(Peer peer, int code, String reason, boolean replaced) {
        if (peers.get(peer.peerId()) != peer) return;
        RemoteGatewayLink link = byPeer.get(peer.peerId());
        boolean streamLost = code == RemoteProtocol.CLOSE_SERVER_DRAINING && peer.inbound() != null;
        String linkCode = streamLost && link != null ? authorization.disconnectCode(link, peer)
            : code == RemoteProtocol.CLOSE_AUTH_UNAVAILABLE || code == RemoteProtocol.CLOSE_NORMAL && !replaced
                ? "ENT_REMOTE_CLOSED" : "ENT_REMOTE_UNAVAILABLE";
        peers.remove(peer.peerId());
        // Moving a socket to a new generation must not invalidate the device login.
        if (peer.owner() != null && code == RemoteProtocol.CLOSE_DEVICE_REVOKED) {
            try {
                if (!peer.owner().equals(mesh.owners.find(peer.peerId()))) {
                    code = RemoteProtocol.CLOSE_NORMAL;
                    reason = "peer replaced";
                }
            } catch (RuntimeException unavailable) {
                code = RemoteProtocol.CLOSE_AUTH_UNAVAILABLE;
            }
        }
        transport.stopBridge(peer, code == RemoteProtocol.CLOSE_SERVER_DRAINING);
        if (peer.inbound() == null) {
            transport.stop(peer.channel());
        }
        try {
            if (link != null) closeLink(link, linkCode);
        } finally {
            try {
                cleanupPresence(peer, replaced);
            } finally {
                transport.reject(peer, code, reason);
            }
        }
    }

    private void cleanupPresence(Peer peer, boolean replaced) {
        try {
            Runnable cleanup = () -> authorizer.onPeerClosed(peer.role(), peer.peerId(), replaced);
            if (peer.owner() != null) mesh.owners.release(peer.peerId(), peer.owner(), cleanup);
            else cleanup.run();
        } catch (RuntimeException exception) {
            LOG.warn("Remote presence cleanup failed role={} type={}", peer.role(), exception.getClass().getSimpleName());
        }
    }

    void closeLink(RemoteGatewayLink link, String code) {
        if (!links.remove(link.linkId, link)) return;
        byPeer.remove(link.hostId, link);
        byPeer.remove(link.controllerId, link);
        if (link.deadlineTask != null) link.deadlineTask.cancel(false);
        boolean retainLease = link.leaseId != null && "ENT_REMOTE_NETWORK".equals(code) && (link.bindings != null || link.resumeGrant != null || !authorizer.relayOnly());
        try {
            if (retainLease) authorizer.detachLease(link.linkId, link.leaseId);
            else if (link.leaseId != null) authorizer.releaseLease(link.linkId, link.leaseId);
        } catch (RuntimeException exception) {
            LOG.warn("Remote lease cleanup failed linkId={} type={}", link.linkId, exception.getClass().getSimpleName());
        } finally {
            for (String peerId : new String[]{link.hostId, link.controllerId}) {
                Peer peer = peers.get(peerId);
                if (peer != null) transport.send(peer, json.createObjectNode().put("v", RemoteProtocol.VERSION).put("kind", "close")
                    .put("linkId", link.linkId).put("seq", link.nextSequence.get(link.otherId(peerId))).put("code", code));
            }
            if (!retainLease) {
                relays.terminal(link.linkId, code);
                authorizer.onLinkClosed(link.tenantId, link.hostId, link.linkId, "ENT_REMOTE_TAKEN_OVER".equals(code));
            }
        }
    }

    Peer peer(String id) { return id == null ? null : peers.get(id); }

    RemoteGatewayLink link(String id) { return links.get(id); }

    RemoteGatewayLink linkFor(String peerId) { return byPeer.get(peerId); }

    boolean owns(Peer peer) { return peer.owner() == null || peer.owner().equals(mesh.owners.find(peer.peerId())); }

    boolean sessionActive(Peer peer) {
        return peer.inbound() != null ? peer.inbound().active() : authorization.sessionActive(peer.channel());
    }

    boolean authorizedPeer(Peer peer) { return authorization.authorizedPeer(peer); }

    void ingress(Peer controller, RemotePipe pipe, boolean binary, Runnable dispatch) {
        authorization.ingress(controller, pipe, binary, dispatch);
    }

    RemotePipe.Receiver inbound() { return transport.inbound(); }

    Peer acceptController(RemoteMesh.Open open, RemotePipe pipe) {
        String device = open.request().path("deviceId").asText();
        Peer host = peers.get(device);
        if (!pipe.active() || !RemoteProtocol.PROTOCOL_SHA256.equals(open.protocol())
            || host == null || host.owner() == null || !host.owner().generation().equals(open.generation())
            || !host.owner().equals(mesh.owners.find(device))
            || peers.containsKey(open.controller())) {
            throw new RemoteControlException("ENT_REMOTE_UNAVAILABLE");
        }
        if (!RemoteProtocol.CONTROLLER_ID.matcher(open.controller()).matches() || !RemoteProtocol.isPublicKey(open.publicKey())
            || !authorizer.authorizePeer(open.identity(), "controller", open.controller(), open.publicKey())) {
            throw new IllegalArgumentException("unauthorized controller");
        }
        Peer peer = new Peer(open.controller(), "controller", null, host.executor(), open.publicKey(), open.identity(), null, pipe);
        peers.put(peer.peerId(), peer);
        authorization.scheduleCheck(peer);
        return peer;
    }
}
