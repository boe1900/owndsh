/**
 * [INPUT]: 依赖 Remote frame、已认证 Netty Channel、write promise 和当前设备与租约授权端口。
 * [OUTPUT]: 串行提交握手与密文转发，普通中继和巡检锁外重验，撤租后丢弃在途授权结果。
 * [POS]: remote carrier 状态机。隔离断线清理故障，Host 替换等待新 presence，write future 结算发送预算。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.domain.RemoteTicketState;
import com.owndsh.enterprise.remote.domain.RemoteControlException;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.DefaultChannelPromise;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.util.AttributeKey;
import io.netty.util.concurrent.EventExecutor;
import io.netty.util.concurrent.ImmediateEventExecutor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;
import tools.jackson.databind.json.JsonMapper;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.ScheduledFuture;

public final class RemoteGateway {
    private static final Logger LOG = LoggerFactory.getLogger(RemoteGateway.class);
    private static final AttributeKey<OutboundState> OUTBOUND = AttributeKey.valueOf(RemoteGateway.class, "outbound");
    private static final AttributeKey<Boolean> AWAITING_PRESENCE = AttributeKey.valueOf(RemoteGateway.class, "awaitingPresence");
    private static final int MAX_PENDING_BYTES = 4 * 1024 * 1024;
    private static final int MAX_PENDING_FRAMES = 256;
    private static final int WEBSOCKET_HEADER_BYTES = 10;
    private final JsonMapper json;
    private final RemoteGatewayAuthorizer authorizer;
    private final Clock clock;
    private final Map<String, Peer> peers = new HashMap<>();
    private final Map<String, Link> links = new HashMap<>();

    public RemoteGateway(JsonMapper json, RemoteGatewayAuthorizer authorizer) {
        this(json, authorizer, Clock.systemUTC());
    }

    RemoteGateway(JsonMapper json, RemoteGatewayAuthorizer authorizer, Clock clock) {
        this.json = Objects.requireNonNull(json, "json");
        this.authorizer = Objects.requireNonNull(authorizer, "authorizer");
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    public synchronized Optional<String> currentConnection(String deviceId) {
        return hostLink(deviceId).map(link -> link.linkId);
    }

    public synchronized void disconnect(String deviceId, String expectedLinkId) {
        Link current = hostLink(deviceId).orElse(null);
        if (current == null) return;
        if (!current.linkId.equals(expectedLinkId)) throw new RemoteControlException("ENT_REMOTE_BUSY");
        try {
            authorizer.revokeLink(current.linkId);
        } finally {
            closeLink(current, "ENT_REMOTE_TAKEN_OVER");
        }
    }

    public synchronized void closeRevokedLink(String linkId) {
        Link link = links.get(linkId);
        if (link != null) closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
    }

    private Optional<Link> hostLink(String deviceId) {
        return links.values().stream().filter(link -> link.hostId.equals(deviceId)).findFirst();
    }

    public synchronized void hello(ChannelHandlerContext context, JsonNode root) {
        Channel channel = context.channel();
        JsonNode payload = root.path("payload");
        String peerId = payload.path("deviceId").asText();
        String role = payload.path("role").asText();
        String publicKey = payload.path("publicKey").asText(null);
        RemotePeerIdentity identity = channel.attr(RemoteUpgradeAuthHandler.PEER_IDENTITY).get();
        if (channel.attr(RemoteWebSocketHandler.PEER_ID).get() != null) {
            reject(channel, RemoteProtocol.CLOSE_PROTOCOL_ERROR, "hello already accepted");
            return;
        }
        if (!sessionActive(channel) || !authorizer.authorizePeer(identity, role, peerId, publicKey)) {
            reject(channel, RemoteProtocol.CLOSE_AUTH_REQUIRED, "peer identity is not authorized");
            return;
        }
        Peer previous = peers.get(peerId);
        if (previous != null) {
            if ("host".equals(role)) channel.attr(AWAITING_PRESENCE).set(true);
            closePeer(previous, RemoteProtocol.CLOSE_NORMAL, "peer replaced", true);
        }
        Peer peer = new Peer(peerId, role, channel, context.executor(), publicKey, identity);
        peers.put(peerId, peer);
        channel.attr(RemoteWebSocketHandler.PEER_ID).set(peerId);
        send(channel, helloAck(root));
        scheduleCheck(peer);
    }

    public synchronized void control(ChannelHandlerContext context, JsonNode root) {
        Peer peer = registeredPeer(context.channel());
        if (peer == null) return;
        switch (root.path("type").asText()) {
            case "presence.update" -> {
                if (activePeer(peer)) presence(peer, root.path("payload"));
            }
            case "connect.request" -> {
                if (activePeer(peer)) connectRequest(peer, root.path("payload"));
            }
            case "connect.accept", "connect.reject", "signal.offer", "signal.answer", "signal.candidate",
                 "transport.selected", "secure.handshake", "error" -> routeLinkFrame(peer, root);
            case "connection.lease.acquire" -> acquireLease(peer, root);
            case "connection.lease.renew" -> renewLease(peer, root);
            case "connection.lease.release" -> {
                if (activePeer(peer)) releaseLease(peer, root);
            }
            default -> {
                if (activePeer(peer)) reject(peer.channel(), RemoteProtocol.CLOSE_PROTOCOL_ERROR, "unsupported control frame");
            }
        }
    }

    void relay(ChannelHandlerContext context, JsonNode root) {
        String linkId = root.path("linkId").asText();
        String kind = root.path("kind").asText();
        Link link;
        Peer peer;
        LinkCheck check;
        synchronized (this) {
            peer = registeredPeer(context.channel());
            if (peer == null) return;
            link = links.get(linkId);
            if (link == null) return;
            boolean closing = "close".equals(kind);
            if (!link.has(peer.peerId()) || closing || link.state != LinkState.LEASED) {
                if (!activePeer(peer)) return;
                Link owned = ownedLink(peer, linkId);
                if (owned != null) closeLink(owned, closing ? "ENT_REMOTE_CLOSED" : "ENT_REMOTE_LEASE_EXPIRED");
                return;
            }
            check = linkCheck(link);
            if (check == null) return;
        }

        LinkAuthorization authorization;
        try {
            authorization = authorizeLink(check);
        } catch (RuntimeException exception) {
            synchronized (this) {
                if (current(check)) {
                    LOG.warn("Remote relay authorization failed type={}", exception.getClass().getSimpleName());
                    closePeer(peer, RemoteProtocol.CLOSE_SERVER_DRAINING, "authorization unavailable");
                }
            }
            return;
        }
        synchronized (this) {
            if (!applyAuthorization(check, authorization)) return;
            long sequence = root.path("seq").asLong(-1);
            if (sequence != link.nextSequence.get(peer.peerId())
                || ("data".equals(kind) && root.path("payload").asText().isEmpty())) {
                closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
                return;
            }
            Peer target = peer == check.host() ? check.controller() : check.host();
            link.nextSequence.put(peer.peerId(), sequence + 1);
            send(target.channel(), root);
        }
    }

    public synchronized void channelClosed(Channel channel) {
        OutboundState outbound = outbound(channel);
        if (outbound.phase == OutboundPhase.OPEN) outbound.phase = OutboundPhase.STOPPED;
        String peerId = channel.attr(RemoteWebSocketHandler.PEER_ID).get();
        Peer current = peers.get(peerId);
        if (current != null && current.channel() == channel) {
            peers.remove(peerId);
            try {
                closeLinks(peerId, "ENT_REMOTE_CLOSED");
            } finally {
                cleanupPresence(current, false);
            }
        }
    }

    private void connectRequest(Peer controller, JsonNode payload) {
        String linkId = payload.path("linkId").asText();
        String deviceId = payload.path("deviceId").asText();
        String controllerId = payload.path("controllerId").asText();
        if (!"controller".equals(controller.role()) || !controller.peerId().equals(controllerId)
            || !RemoteProtocol.LINK_ID.matcher(linkId).matches()) {
            reject(controller.channel(), RemoteProtocol.CLOSE_PROTOCOL_ERROR, "controller identity does not match");
            return;
        }
        Peer host = peers.get(deviceId);
        if (host == null || !"host".equals(host.role()) || Boolean.TRUE.equals(host.channel().attr(AWAITING_PRESENCE).get())
            || !RemoteProtocol.isPublicKey(host.publicKey()) || !activePeer(host)) {
            sendError(controller.channel(), "ENT_REMOTE_UNAVAILABLE", "host is offline", true);
            return;
        }
        if (links.containsKey(linkId) || links.values().stream().anyMatch(link -> link.has(host.peerId()) || link.has(controller.peerId()))) {
            sendError(controller.channel(), "ENT_REMOTE_BUSY", "peer already has a link", true);
            return;
        }
        Optional<RemoteTicketState> grant = authorizer.consumeTicket(payload.path("ticket").asText(), linkId,
            deviceId, controllerId, controller.publicKey(), controller.identity());
        if (grant.isEmpty() || !host.publicKey().equals(grant.get().hostPublicKey())) {
            sendError(controller.channel(), "ENT_AUTH_REQUIRED", "ticket is invalid or expired", false);
            return;
        }
        Link link = new Link(linkId, grant.get().tenantId(), host.peerId(), controller.peerId(), grant.get().expiresAt());
        links.put(linkId, link);
        ObjectNode verified = (ObjectNode) payload.deepCopy();
        verified.put("controllerPublicKey", grant.get().controllerPublicKey());
        verified.put("hostPublicKey", grant.get().hostPublicKey());
        send(host.channel(), rootFrame("connect.request", verified));
        scheduleDeadline(link, link.ticketExpiresAt);
    }

    private void routeLinkFrame(Peer source, JsonNode root) {
        Link link = authorizedControlLink(source, root);
        if (link == null) return;
        Peer target = peers.get(link.otherId(source.peerId()));
        if (target == null || !open(target)) {
            closeLink(link, "ENT_REMOTE_UNAVAILABLE");
            return;
        }
        String type = root.path("type").asText();
        boolean host = source.peerId().equals(link.hostId);
        boolean valid = switch (type) {
            case "connect.accept", "connect.reject" -> host && link.state == LinkState.CONNECTING;
            case "signal.offer" -> !host && link.state == LinkState.ACCEPTED;
            case "signal.answer" -> host && link.state == LinkState.ACCEPTED;
            case "signal.candidate" -> link.state == LinkState.ACCEPTED;
            case "transport.selected" -> !host && link.state == LinkState.ACCEPTED && "relay".equals(root.path("payload").path("kind").asText());
            case "secure.handshake" -> validHandshake(link, host, root.path("payload"));
            case "error" -> true;
            default -> false;
        };
        if (!valid) {
            closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
            return;
        }
        if ("connect.reject".equals(type) || "error".equals(type)) {
            send(target.channel(), root);
            closeLink(link, "ENT_REMOTE_CLOSED");
            return;
        }
        JsonNode outgoing = root;
        if ("connect.accept".equals(type)) {
            link.state = LinkState.ACCEPTED;
            ObjectNode accepted = (ObjectNode) root.deepCopy();
            ((ObjectNode) accepted.path("payload")).put("expiresAt", link.ticketExpiresAt.toEpochMilli());
            outgoing = accepted;
        }
        if ("transport.selected".equals(type)) link.state = LinkState.RELAY;
        if ("secure.handshake".equals(type)) link.state = host ? LinkState.HANDSHAKE_EXCHANGED : LinkState.CONTROLLER_HANDSHAKE;
        send(target.channel(), outgoing);
    }

    private boolean validHandshake(Link link, boolean host, JsonNode payload) {
        if (!payload.path("counter").isIntegralNumber() || !validPayload(payload.path("message").asText(null), 3072)) return false;
        return !host && link.state == LinkState.RELAY && payload.path("counter").asLong(-1) == 0
            || host && link.state == LinkState.CONTROLLER_HANDSHAKE && payload.path("counter").asLong(-1) == 1;
    }

    private void acquireLease(Peer source, JsonNode root) {
        Link link = authorizedControlLink(source, root);
        if (link == null) return;
        String leaseId = root.path("payload").path("leaseId").asText();
        if (!source.peerId().equals(link.controllerId) || link.state != LinkState.HANDSHAKE_EXCHANGED) {
            closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
            return;
        }
        Optional<Instant> expires = authorizer.acquireLease(link.linkId, leaseId, RemoteProtocol.LEASE_TTL_SECONDS);
        if (expires.isEmpty()) {
            closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
            return;
        }
        link.leaseId = leaseId;
        link.leaseExpiresAt = expires.get();
        link.state = LinkState.LEASED;
        authorizer.onLinkEstablished(link.tenantId, link.hostId, link.linkId);
        broadcastLease(link, root);
        scheduleDeadline(link, link.leaseExpiresAt);
    }

    private void renewLease(Peer source, JsonNode root) {
        Link link = authorizedControlLink(source, root);
        if (link == null) return;
        String leaseId = root.path("payload").path("leaseId").asText();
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
        Link link = ownedLink(source, root.path("payload").path("linkId").asText());
        if (link == null) return;
        if (!source.peerId().equals(link.controllerId) || link.leaseId == null
            || !link.leaseId.equals(root.path("payload").path("leaseId").asText())) {
            closeLink(link, "ENT_REMOTE_PROTOCOL_ERROR");
            return;
        }
        closeLink(link, "ENT_REMOTE_CLOSED");
    }

    private void broadcastLease(Link link, JsonNode root) {
        ObjectNode frame = (ObjectNode) root.deepCopy();
        ((ObjectNode) frame.path("payload")).put("expiresAt", link.leaseExpiresAt.toEpochMilli());
        Peer host = peers.get(link.hostId);
        Peer controller = peers.get(link.controllerId);
        for (Peer peer : new Peer[]{host, controller}) {
            if (links.get(link.linkId) != link) return;
            if (peer != null && peers.get(peer.peerId()) == peer) send(peer.channel(), frame);
        }
    }

    private void presence(Peer source, JsonNode payload) {
        if (!"host".equals(source.role())) {
            reject(source.channel(), RemoteProtocol.CLOSE_PROTOCOL_ERROR, "only host can publish presence");
            return;
        }
        if (authorizer.onPresence(source.peerId(), source.publicKey(), payload.path("state").asText(),
            payload.path("remoteEnabled").asBoolean(false), payload.path("capabilities").toString(), clock.millis())) {
            source.channel().attr(AWAITING_PRESENCE).set(null);
        }
    }

    private Peer registeredPeer(Channel channel) {
        Peer peer = peers.get(channel.attr(RemoteWebSocketHandler.PEER_ID).get());
        if (peer == null || peer.channel() != channel) {
            reject(channel, RemoteProtocol.CLOSE_AUTH_REQUIRED, "hello is required");
            return null;
        }
        return peer;
    }

    private boolean activePeer(Peer peer) {
        if (!open(peer) || !authorizedPeer(peer)) {
            closePeer(peer, RemoteProtocol.CLOSE_DEVICE_REVOKED, "peer authorization expired");
            return false;
        }
        return true;
    }

    private boolean open(Peer peer) {
        return peer.channel().isActive() && !RemoteWebSocketHandler.closing(peer.channel())
            && outbound(peer.channel()).phase == OutboundPhase.OPEN;
    }

    private boolean authorizedPeer(Peer peer) {
        return sessionActive(peer.channel()) && authorizer.isPeerActive(peer.identity(), peer.role(), peer.peerId(), peer.publicKey());
    }

    private boolean sessionActive(Channel channel) {
        var active = channel.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).get();
        return active != null && active.getAsBoolean();
    }

    private Link ownedLink(Peer peer, String linkId) {
        Link link = links.get(linkId);
        if (link == null) return null;
        if (!link.has(peer.peerId())) {
            sendError(peer.channel(), "ENT_REMOTE_LINK_NOT_FOUND", "link is not active", false);
            return null;
        }
        return link;
    }

    private Link authorizedControlLink(Peer peer, JsonNode root) {
        String linkId = root.path("payload").path("linkId").asText();
        Link link = links.get(linkId);
        if (link == null) return null;
        if (!link.has(peer.peerId())) {
            if (activePeer(peer)) ownedLink(peer, linkId);
            return null;
        }
        return validateLink(link) ? link : null;
    }

    private boolean validateLink(Link link) {
        LinkCheck check = linkCheck(link);
        return check != null && applyAuthorization(check, authorizeLink(check));
    }

    private LinkCheck linkCheck(Link link) {
        Peer host = peers.get(link.hostId);
        Peer controller = peers.get(link.controllerId);
        if (host == null || controller == null || !open(host) || !open(controller)) {
            closeLink(link, "ENT_REMOTE_UNAVAILABLE");
            return null;
        }
        return new LinkCheck(link, host, controller, link.leaseId);
    }

    private LinkAuthorization authorizeLink(LinkCheck check) {
        if (!authorizedPeer(check.host())) return new LinkAuthorization(check.host(), false);
        if (!authorizedPeer(check.controller())) return new LinkAuthorization(check.controller(), false);
        String linkId = check.link().linkId;
        boolean active = check.leaseId() == null ? authorizer.isLinkActive(linkId) : authorizer.isLeaseActive(linkId, check.leaseId());
        return new LinkAuthorization(null, active);
    }

    private boolean current(LinkCheck check) {
        Link link = check.link();
        return links.get(link.linkId) == link && Objects.equals(link.leaseId, check.leaseId());
    }

    private boolean applyAuthorization(LinkCheck check, LinkAuthorization authorization) {
        if (!current(check)) return false;
        if (authorization.unauthorized() != null) {
            closePeer(authorization.unauthorized(), RemoteProtocol.CLOSE_DEVICE_REVOKED, "peer authorization expired");
            return false;
        }
        Link link = check.link();
        if (!open(check.host()) || !open(check.controller())) {
            closeLink(link, "ENT_REMOTE_UNAVAILABLE");
            return false;
        }
        if (!authorization.active() || !link.deadline().isAfter(clock.instant())) {
            closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
            return false;
        }
        return true;
    }

    private void scheduleCheck(Peer peer) {
        if (peers.get(peer.peerId()) != peer) return;
        peer.executor().schedule(() -> checkPeer(peer), 1, TimeUnit.SECONDS);
    }

    private void checkPeer(Peer peer) {
        LinkCheck check;
        synchronized (this) {
            if (peers.get(peer.peerId()) != peer) return;
            Link link = links.values().stream()
                .filter(candidate -> candidate.controllerId.equals(peer.peerId())).findFirst().orElse(null);
            check = link == null ? null : linkCheck(link);
        }
        try {
            if (check != null) {
                LinkAuthorization authorization = authorizeLink(check);
                synchronized (this) {
                    applyAuthorization(check, authorization);
                    scheduleCheck(peer);
                }
            } else {
                boolean authorized = authorizedPeer(peer);
                synchronized (this) {
                    if (peers.get(peer.peerId()) != peer) return;
                    if (open(peer) && authorized) scheduleCheck(peer);
                    else closePeer(peer, RemoteProtocol.CLOSE_DEVICE_REVOKED, "peer authorization expired");
                }
            }
        } catch (RuntimeException exception) {
            synchronized (this) {
                if (peers.get(peer.peerId()) != peer) return;
                if (check == null || current(check)) closePeer(peer, RemoteProtocol.CLOSE_SERVER_DRAINING, "authorization unavailable");
                else scheduleCheck(peer);
            }
        }
    }

    private void scheduleDeadline(Link link, Instant deadline) {
        if (links.get(link.linkId) != link) return;
        Peer controller = peers.get(link.controllerId);
        if (controller == null) return;
        if (link.deadlineTask != null) link.deadlineTask.cancel(false);
        link.deadlineTask = controller.executor().schedule(() -> checkDeadline(link),
            Math.max(1, Duration.between(clock.instant(), deadline).toMillis()), TimeUnit.MILLISECONDS);
    }

    private synchronized void checkDeadline(Link link) {
        if (links.get(link.linkId) != link) return;
        Instant deadline = link.deadline();
        if (deadline.isAfter(clock.instant())) scheduleDeadline(link, deadline);
        else closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
    }

    private ObjectNode helloAck(JsonNode root) {
        ObjectNode payload = json.createObjectNode().put("peerRole", root.path("payload").path("role").asText())
            .put("protocolSha256", RemoteProtocol.PROTOCOL_SHA256).put("serverTime", clock.millis());
        return rootFrame("hello.ack", payload).put("id", root.path("id").asText());
    }

    private ObjectNode rootFrame(String type, JsonNode payload) {
        return json.createObjectNode().put("v", RemoteProtocol.VERSION).put("type", type)
            .put("id", frameId()).put("ts", clock.millis()).set("payload", payload.deepCopy());
    }

    private static boolean validPayload(String payload, int maxBytes) {
        if (payload == null || payload.isEmpty()) return false;
        try { return Base64.getDecoder().decode(payload).length <= maxBytes; }
        catch (IllegalArgumentException exception) { return false; }
    }

    private void send(Channel channel, JsonNode value) {
        OutboundState outbound = outbound(channel);
        if (!channel.isActive() || RemoteWebSocketHandler.closing(channel) || outbound.phase != OutboundPhase.OPEN) return;
        var handler = channel.pipeline().context(RemoteWebSocketHandler.class);
        EventExecutor executor = handler == null || handler.executor() == channel.eventLoop()
            ? ImmediateEventExecutor.INSTANCE : handler.executor();
        var promise = new DefaultChannelPromise(channel, executor);
        TextWebSocketFrame frame = new TextWebSocketFrame(json.writeValueAsString(value));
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

    private synchronized void completeWrite(Channel channel, OutboundState outbound, int bytes, boolean success) {
        outbound.pendingBytes -= bytes;
        outbound.pendingFrames--;
        if (!success) failOutbound(channel, outbound, "outbound write failed");
    }

    private void failOutbound(Channel channel, OutboundState outbound, String reason) {
        if (outbound.phase != OutboundPhase.OPEN) return;
        outbound.phase = OutboundPhase.STOPPED;
        Peer peer = peers.get(channel.attr(RemoteWebSocketHandler.PEER_ID).get());
        if (peer != null && peer.channel() == channel) closePeer(peer, RemoteProtocol.CLOSE_SERVER_DRAINING, reason);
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

    private void sendError(Channel channel, String code, String message, boolean retryable) {
        send(channel, rootFrame("error", json.createObjectNode().put("code", code).put("message", message).put("retryable", retryable)));
    }

    private void reject(Channel channel, int code, String reason) {
        outbound(channel).phase = OutboundPhase.STOPPED;
        RemoteWebSocketHandler.close(channel, code, reason);
    }

    private void closePeer(Peer peer, int code, String reason) {
        closePeer(peer, code, reason, false);
    }

    private void closePeer(Peer peer, int code, String reason, boolean replaced) {
        if (!peers.remove(peer.peerId(), peer)) return;
        OutboundState outbound = outbound(peer.channel());
        if (outbound.phase == OutboundPhase.OPEN) outbound.phase = OutboundPhase.STOPPED;
        try {
            closeLinks(peer.peerId(), "ENT_REMOTE_UNAVAILABLE");
        } finally {
            try {
                cleanupPresence(peer, replaced);
            } finally {
                reject(peer.channel(), code, reason);
            }
        }
    }

    private void cleanupPresence(Peer peer, boolean replaced) {
        try {
            authorizer.onPeerClosed(peer.role(), peer.peerId(), replaced);
        } catch (RuntimeException exception) {
            LOG.warn("Remote presence cleanup failed role={} type={}", peer.role(), exception.getClass().getSimpleName());
        }
    }

    private void closeLinks(String peerId, String code) {
        links.values().stream().filter(link -> link.has(peerId)).toList().forEach(link -> closeLink(link, code));
    }

    private void closeLink(Link link, String code) {
        if (!links.remove(link.linkId, link)) return;
        if (link.deadlineTask != null) link.deadlineTask.cancel(false);
        try {
            if (link.leaseId != null) authorizer.releaseLease(link.linkId, link.leaseId);
        } catch (RuntimeException exception) {
            LOG.warn("Remote lease cleanup failed linkId={} type={}", link.linkId, exception.getClass().getSimpleName());
        } finally {
            for (String peerId : new String[]{link.hostId, link.controllerId}) {
                Peer peer = peers.get(peerId);
                if (peer != null) send(peer.channel(), json.createObjectNode().put("v", RemoteProtocol.VERSION).put("kind", "close")
                    .put("linkId", link.linkId).put("seq", link.nextSequence.get(link.otherId(peerId))).put("code", code));
            }
            authorizer.onLinkClosed(link.tenantId, link.hostId, link.linkId, "ENT_REMOTE_TAKEN_OVER".equals(code));
        }
    }

    private enum LinkState { CONNECTING, ACCEPTED, RELAY, CONTROLLER_HANDSHAKE, HANDSHAKE_EXCHANGED, LEASED }

    private enum OutboundPhase { OPEN, STOPPED }

    private static final class OutboundState {
        private int pendingBytes;
        private int pendingFrames;
        private OutboundPhase phase = OutboundPhase.OPEN;
    }

    private record Peer(String peerId, String role, Channel channel, EventExecutor executor,
                        String publicKey, RemotePeerIdentity identity) {}

    private record LinkCheck(Link link, Peer host, Peer controller, String leaseId) {}

    private record LinkAuthorization(Peer unauthorized, boolean active) {}

    private static final class Link {
        private final String linkId;
        private final String tenantId;
        private final String hostId;
        private final String controllerId;
        private final Instant ticketExpiresAt;
        private final Map<String, Long> nextSequence = new HashMap<>();
        private LinkState state = LinkState.CONNECTING;
        private String leaseId;
        private Instant leaseExpiresAt;
        private ScheduledFuture<?> deadlineTask;

        private Link(String linkId, String tenantId, String hostId, String controllerId, Instant ticketExpiresAt) {
            this.linkId = linkId;
            this.tenantId = tenantId;
            this.hostId = hostId;
            this.controllerId = controllerId;
            this.ticketExpiresAt = ticketExpiresAt;
            nextSequence.put(hostId, 0L);
            nextSequence.put(controllerId, 0L);
        }

        private boolean has(String peerId) { return hostId.equals(peerId) || controllerId.equals(peerId); }
        private String otherId(String peerId) { return hostId.equals(peerId) ? controllerId : hostId; }
        private Instant deadline() { return state == LinkState.LEASED ? leaseExpiresAt : ticketExpiresAt; }
    }

    private static String frameId() {
        char[] alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ".toCharArray();
        byte[] bytes = new byte[26];
        new java.security.SecureRandom().nextBytes(bytes);
        StringBuilder value = new StringBuilder("rf_");
        for (byte element : bytes) value.append(alphabet[element & 31]);
        return value.toString();
    }
}
