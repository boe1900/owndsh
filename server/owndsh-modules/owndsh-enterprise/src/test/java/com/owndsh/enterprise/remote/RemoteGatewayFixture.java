package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.domain.RemoteTicketState;
import io.netty.buffer.Unpooled;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

abstract class RemoteGatewayFixture {
    static final String HOST_ID = "9001";
    static final String CONTROLLER_ID = "ctl_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    static final String LINK_ID = "rln_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    static final String LEASE_ID = "lease_01ARZ3NDEKTSV4RR";
    static final String KEY = Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[32]);
    static final JsonMapper JSON = JsonMapper.builder().build();

    static String link() { return "\"linkId\":\"" + LINK_ID + "\""; }
    static String lease() { return link() + ",\"leaseId\":\"" + LEASE_ID + "\""; }
    static String handshake(int bytes) {
        return ",\"handshake\":\"" + Base64.getEncoder().encodeToString(new byte[bytes]) + "\"";
    }
    static byte[] relayBytes(String linkId, long sequence, int size) {
        ByteBuffer bytes = ByteBuffer.allocate(40 + size);
        bytes.put((byte) 0x4f).put((byte) 2).put(linkId.getBytes(StandardCharsets.US_ASCII)).putLong(sequence);
        for (int i = 0; i < size; i++) bytes.put((byte) i);
        return bytes.array();
    }

    static BinaryWebSocketFrame relay(long sequence) {
        return new BinaryWebSocketFrame(Unpooled.wrappedBuffer(relayBytes(LINK_ID, sequence, 17)));
    }

    static void assertRelay(EmbeddedChannel channel, String linkId, long sequence) {
        Object value = channel.readOutbound();
        assertThat(value).isInstanceOf(BinaryWebSocketFrame.class);
        var frame = (BinaryWebSocketFrame) value;
        try {
            assertThat(io.netty.buffer.ByteBufUtil.getBytes(frame.content())).isEqualTo(relayBytes(linkId, sequence, 17));
        } finally { frame.release(); }
    }

    static String hello(String role, String peerId) {
        return "\"role\":\"" + role + "\",\"deviceId\":\"" + peerId + "\",\"capabilities\":[\"remote.connect\"],\"publicKey\":\"" + KEY + "\",\"protocolSha256\":\"" + RemoteProtocol.PROTOCOL_SHA256 + "\"";
    }
    static String request(String hostId, String controllerId, String linkId) {
        return "\"linkId\":\"" + linkId + "\",\"deviceId\":\"" + hostId + "\",\"controllerId\":\"" + controllerId
            + "\",\"ticket\":\"test-ticket\",\"iceServers\":[],\"controllerPublicKey\":\"untrusted\",\"hostPublicKey\":\"untrusted\"" + handshake(96);
    }
    static String control(String type, String payload) {
        return "{\"v\":1,\"type\":\"" + type + "\",\"id\":\"rf_01ARZ3NDEKTSV4RRFFQ69G5FAV\",\"ts\":0,\"payload\":{" + payload + "}}";
    }

    static void send(EmbeddedChannel channel, String type, String payload) {
        channel.writeInbound(new TextWebSocketFrame(control(type, payload)));
    }

    static JsonNode read(EmbeddedChannel channel) {
        Object value = channel.readOutbound();
        assertThat(value).isInstanceOf(TextWebSocketFrame.class);
        TextWebSocketFrame frame = (TextWebSocketFrame) value;
        try { return JSON.readTree(frame.text()); }
        finally { frame.release(); }
    }

    static void assertClose(EmbeddedChannel channel, String code) {
        JsonNode frame = read(channel);
        assertThat(frame.path("kind").asText()).isEqualTo("close");
        assertThat(frame.path("code").asText()).isEqualTo(code);
    }

    static void assertReleased(RemotePendingWrites pending) {
        assertThat(pending.writes).allSatisfy(write -> {
            assertThat(write.promise().isDone()).isTrue();
            assertThat(write.frame().refCnt()).isZero();
        });
    }

    static final class Pair implements AutoCloseable {
        final MutableClock clock;
        final FakeAuthorizer authorizer;
        final RemoteGateway gateway;
        final String hostId;
        final String controllerId;
        final String linkId;
        final AtomicBoolean controllerSession = new AtomicBoolean(true);
        final EmbeddedChannel host;
        final EmbeddedChannel controller;

        Pair() { this(null, HOST_ID, CONTROLLER_ID, LINK_ID); }

        Pair(Pair shared, String hostId, String controllerId, String linkId) {
            clock = shared == null ? new MutableClock() : shared.clock;
            authorizer = shared == null ? new FakeAuthorizer(clock) : shared.authorizer;
            gateway = shared == null ? new RemoteGateway(JSON, authorizer, clock, clock::nanoTime) : shared.gateway;
            this.hostId = hostId;
            this.controllerId = controllerId;
            this.linkId = linkId;
            host = channel("host", hostId, new AtomicBoolean(true));
            controller = channel("controller", controllerId, controllerSession);
        }

        String link() { return "\"linkId\":\"" + linkId + "\""; }
        String lease() { return link() + ",\"leaseId\":\"" + LEASE_ID + "\""; }

        EmbeddedChannel channel(String role, String peerId, AtomicBoolean session) {
            EmbeddedChannel channel = new EmbeddedChannel(new RemoteWebSocketHandler(JSON, RemoteProtocol.MAX_FRAME_BYTES, gateway));
            try {
                channel.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(session::get);
                channel.attr(RemoteUpgradeAuthHandler.PEER_IDENTITY).set(new RemotePeerIdentity("tenant", 1, "harness", "installation"));
                send(channel, "hello", hello(role, peerId));
                assertThat(read(channel).path("type").asText()).isEqualTo("hello.ack");
                return channel;
            } catch (RuntimeException | AssertionError exception) {
                channel.finishAndReleaseAll();
                throw exception;
            }
        }

        void request() {
            send(controller, "connect.request", RemoteGatewayFixture.request(hostId, controllerId, linkId));
        }
        JsonNode connect() { request(); return read(host); }
        void handshake() {
            send(host, "connect.accept", link() + ",\"expiresAt\":0" + RemoteGatewayFixture.handshake(48));
            assertThat(read(controller).path("type").asText()).isEqualTo("connect.accept");
        }
        void acquire() {
            send(controller, "connection.lease.acquire", lease());
            assertThat(read(host).path("payload").path("expiresAt").asLong()).isEqualTo(clock.millis() + 60_000);
            assertThat(read(controller).path("payload").path("expiresAt").asLong()).isEqualTo(clock.millis() + 60_000);
        }
        void advance(int seconds) {
            clock.now = clock.now.plusSeconds(seconds);
            controller.advanceTimeBy(seconds, TimeUnit.SECONDS);
            controller.runScheduledPendingTasks();
            host.advanceTimeBy(seconds, TimeUnit.SECONDS);
            host.runScheduledPendingTasks();
        }
        @Override public void close() { controller.finishAndReleaseAll(); host.finishAndReleaseAll(); }
    }

    static final class MutableClock extends Clock {
        Instant now = Instant.parse("2026-11-11T00:00:00Z");
        long nanoTime() { return TimeUnit.SECONDS.toNanos(now.getEpochSecond()) + now.getNano(); }
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }

    static final class FakeAuthorizer implements RemoteGatewayAuthorizer {
        final Clock clock;
        final AtomicInteger peerChecks = new AtomicInteger();
        final AtomicInteger leaseChecks = new AtomicInteger();
        boolean relayOnly;
        boolean leaseActive = true;
        boolean revokeFails;
        boolean releaseFails;
        boolean presenceCleanupFails;
        Runnable leaseCheck = () -> {};
        volatile Runnable beforeRenew = () -> {};
        final java.util.Set<String> revoked = new java.util.HashSet<>();
        String rotatedLease;
        String acquiredLease;
        boolean denyLease;
        int renewals;
        int releases;
        volatile long presenceTime;
        String ticketKey = KEY;
        FakeAuthorizer(Clock clock) { this.clock = clock; }
        @Override public boolean relayOnly() { return relayOnly; }
        @Override public boolean authorizePeer(RemotePeerIdentity identity, String role, String peerId, String publicKey) { return true; }
        @Override public boolean isPeerActive(RemotePeerIdentity identity, String role, String peerId, String publicKey) {
            peerChecks.incrementAndGet();
            return true;
        }
        @Override public long relayLifetime(RelayAccess access) { return isLeaseActive(access.grant().linkId(), acquiredLease) ? 60_000 : 0; }
        @Override public boolean isLinkActive(String linkId) { return !revoked.contains(linkId); }
        @Override public boolean isLeaseActive(String linkId, String leaseId) {
            leaseChecks.incrementAndGet();
            boolean active = leaseActive && !revoked.contains(linkId);
            leaseCheck.run();
            return active;
        }
        @Override public Optional<RemoteTicketState> consumeTicket(String ticket, String linkId, String deviceId, String controllerId, String key, RemotePeerIdentity identity) {
            return Optional.of(new RemoteTicketState("tenant", 1, deviceId, linkId, controllerId, key, "installation", ticketKey, List.of("remote.connect"), clock.instant().plusSeconds(10)));
        }
        @Override public Optional<Instant> acquireLease(String linkId, String leaseId, int ttlSeconds) {
            if (denyLease) return Optional.empty();
            acquiredLease = leaseId;
            return Optional.of(clock.instant().plusSeconds(ttlSeconds));
        }
        @Override
        public Optional<RemoteTicketState> resumeGrant(String linkId, String leaseId, String deviceId, String hostKey,
            String controllerId, String controllerKey, RemotePeerIdentity identity) {
            if (!java.util.Objects.requireNonNullElse(acquiredLease, LEASE_ID).equals(leaseId) || !isLeaseActive(linkId, leaseId)) return Optional.empty();
            return consumeTicket("", linkId, deviceId, controllerId, controllerKey, identity);
        }
        @Override
        public Optional<Instant> rotateLease(RemoteTicketState grant, String leaseId, String next, int ttlSeconds) {
            rotatedLease = next;
            return Optional.of(clock.instant().plusSeconds(ttlSeconds));
        }
        @Override public boolean renewLease(String linkId, String leaseId, int ttlSeconds) { beforeRenew.run(); renewals++; return true; }
        @Override public void releaseLease(String linkId, String leaseId) {
            releases++;
            if (releaseFails) throw new IllegalStateException("lease storage unavailable");
        }
        @Override public void revokeLink(String linkId) {
            if (revokeFails) throw new IllegalStateException("authorization unavailable");
            revoked.add(linkId);
        }
        @Override public void onPeerClosed(String role, String peerId, boolean replaced) {
            if ("host".equals(role) && presenceCleanupFails) throw new IllegalStateException("presence storage unavailable");
        }
        @Override public boolean onPresence(String deviceId, String key, String state, boolean enabled, String capabilities, long time) {
            presenceTime = time;
            return true;
        }
    }
}
