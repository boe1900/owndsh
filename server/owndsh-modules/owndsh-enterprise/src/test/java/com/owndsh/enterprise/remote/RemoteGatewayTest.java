package com.owndsh.enterprise.remote;

import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;

import java.util.Base64;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class RemoteGatewayTest extends RemoteGatewayFixture {
    @ParameterizedTest
    @ValueSource(strings = {"signal.offer", "signal.answer", "signal.candidate", "transport.selected", "secure.handshake"})
    void rejectsRawSignalingEvenOnAnAcceptedLink(String type) {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake();
            boolean fromHost = "signal.answer".equals(type);
            EmbeddedChannel sender = fromHost ? pair.host : pair.controller;
            send(sender, type, link());
            CloseWebSocketFrame close = sender.readOutbound();
            try { assertThat(close.statusCode()).isEqualTo(RemoteProtocol.CLOSE_PROTOCOL_ERROR); }
            finally { close.release(); }
            assertClose(fromHost ? pair.controller : pair.host, "ENT_REMOTE_CLOSED");
        }
    }

    @Test
    void temporaryUnwritabilityPreservesOrderedRelayAndBothCarriers() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.host.unsafe().outboundBuffer().setUserDefinedWritability(1, false);
            assertThat(pair.host.isWritable()).isFalse();
            for (int sequence = 0; sequence < 8; sequence++) {
                pair.controller.writeInbound(relay(sequence));
            }
            assertThat(pair.host.isActive()).as("temporary high watermark must keep the host carrier active").isTrue();
            pair.host.unsafe().outboundBuffer().setUserDefinedWritability(1, true);
            for (int sequence = 0; sequence < 8; sequence++) {
                assertRelay(pair.host, LINK_ID, sequence);
            }
            assertThat((Object) pair.host.readOutbound()).isNull();
            assertThat((Object) pair.controller.readOutbound()).isNull();
            assertThat(pair.host.isActive()).isTrue();
            assertThat(pair.controller.isActive()).isTrue();
        }
    }

    @Test
    void bindsVerifiedKeysAndAcknowledgesLeaseToBothEndpointsBeforeRelay() {
        try (var pair = new Pair()) {
            JsonNode request = pair.connect();
            assertThat(request.at("/payload/handshake").asText()).isEqualTo("A".repeat(128));
            assertThat(request.path("payload").path("hostPublicKey").asText()).isEqualTo(KEY);
            assertThat(request.path("payload").path("controllerPublicKey").asText()).isEqualTo(KEY);
            pair.handshake();
            pair.acquire();
            send(pair.controller, "connection.lease.renew", lease());
            assertThat(read(pair.host).path("type").asText()).isEqualTo("connection.lease.renew");
            assertThat(read(pair.controller).path("payload").path("expiresAt").asLong()).isEqualTo(pair.clock.millis() + 60_000);
            pair.controller.writeInbound(relay(0));
            assertRelay(pair.host, LINK_ID, 0);
            pair.controller.writeInbound(relay(2));
            assertClose(pair.host, "ENT_REMOTE_PROTOCOL_ERROR");
            assertClose(pair.controller, "ENT_REMOTE_PROTOCOL_ERROR");
            assertThat(pair.host.isActive()).isTrue();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"early-data", "early-lease", "controller-accept", "missing-answer",
        "duplicate-answer", "host-acquire", "wrong-size", "invalid-base64"})
    void rejectsInvalidRoleAndStepWithoutClosingHostCarrier(String violation) {
        try (var pair = new Pair()) {
            pair.connect();
            switch (violation) {
                case "early-data" -> pair.controller.writeInbound(relay(0));
                case "early-lease" -> send(pair.controller, "connection.lease.acquire", lease());
                case "controller-accept" -> send(pair.controller, "connect.accept", link() + handshake(48));
                case "missing-answer" -> send(pair.host, "connect.accept", link());
                case "wrong-size" -> send(pair.host, "connect.accept", link() + handshake(96));
                case "invalid-base64" -> send(pair.host, "connect.accept", link() + handshake(48).replace('A', '*'));
                case "duplicate-answer" -> { pair.handshake(); send(pair.host, "connect.accept", link() + handshake(48)); }
                case "host-acquire" -> { pair.handshake(); send(pair.host, "connection.lease.acquire", lease()); }
            }
            assertThat(read(pair.host).path("kind").asText()).isEqualTo("close");
            assertThat(read(pair.controller).path("kind").asText()).isEqualTo("close");
            assertThat(pair.host.isActive()).isTrue();
        }
    }

    @Test
    void releaseAndControllerDisconnectLeaveHostAvailable() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            send(pair.controller, "connection.lease.release", lease());
            assertClose(pair.host, "ENT_REMOTE_CLOSED"); assertClose(pair.controller, "ENT_REMOTE_CLOSED");
            assertThat(pair.authorizer.releases).isEqualTo(1);
            pair.connect();
            pair.controller.close();
            assertClose(pair.host, "ENT_REMOTE_CLOSED");
            assertThat(pair.host.isActive()).isTrue();
        }
    }

    @Test
    void neverUsesControllerIceServersWhenNoServersAreConfigured() {
        try (var pair = new Pair()) {
            send(pair.controller, "connect.request", request(HOST_ID, CONTROLLER_ID, LINK_ID)
                .replace("[]", "[{\"urls\":[\"stun:untrusted.example.test\"]}]"));
            JsonNode request = read(pair.host).path("payload");
            assertThat(request.path("iceServers").isArray()).isTrue();
            assertThat(request.path("iceServers").size()).isZero();
        }
    }

    @Test
    void revokedLeaseEndsIdleDirectConnectionWithoutAnyRelayData() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.authorizer.revokeLink(LINK_ID);
            pair.advance(1);
            assertClose(pair.host, "ENT_REMOTE_LEASE_EXPIRED");
            assertClose(pair.controller, "ENT_REMOTE_LEASE_EXPIRED");
            assertThat(pair.authorizer.releases).isOne();
            assertThat(pair.gateway.currentConnection(HOST_ID)).isEmpty();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"tcp", "graceful", "revoked", "protocol", "expired-session"})
    void onlyUnexpectedHostLossWithCurrentAuthorizationIsRetryable(String reason) {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            switch (reason) {
                case "tcp" -> pair.host.close();
                case "graceful" -> RemoteWebSocketHandler.close(pair.host, 1000, "normal");
                case "revoked" -> {
                    pair.authorizer.revokeLink(LINK_ID);
                    pair.host.close();
                }
                case "protocol" -> pair.host.writeInbound(new TextWebSocketFrame("invalid"));
                case "expired-session" -> {
                    pair.host.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> false);
                    pair.host.close();
                }
            }
            assertClose(pair.controller, switch (reason) {
                case "tcp" -> "ENT_REMOTE_NETWORK";
                case "revoked", "expired-session" -> "ENT_REMOTE_LEASE_EXPIRED";
                default -> "ENT_REMOTE_CLOSED";
            });
            assertThat(pair.authorizer.releases).isEqualTo("tcp".equals(reason) ? 0 : 1);
            assertThat(pair.controller.isActive()).isTrue();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"host", "controller", "before-lease", "revoked", "network-code", "other-code", "relay-only"})
    void onlyLeasedHostMayReportDirectPathLoss(String source) {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake();
            pair.authorizer.relayOnly = "relay-only".equals(source);
            if (!"before-lease".equals(source)) pair.acquire();
            if ("revoked".equals(source)) pair.authorizer.revokeLink(LINK_ID);
            String code = switch (source) {
                case "network-code" -> "ENT_REMOTE_NETWORK";
                case "other-code" -> "ENT_REMOTE_TAKEN_OVER";
                default -> "ENT_REMOTE_DIRECT_LOST";
            };
            var sender = "controller".equals(source) ? pair.controller : pair.host;
            sender.writeInbound(new TextWebSocketFrame("{\"v\":1,\"kind\":\"close\"," + link()
                + ",\"seq\":0,\"code\":\"" + code + "\"}"));
            String expected = switch (source) {
                case "host" -> "ENT_REMOTE_DIRECT_LOST";
                case "revoked" -> "ENT_REMOTE_LEASE_EXPIRED";
                default -> "ENT_REMOTE_CLOSED";
            };
            assertClose(pair.controller, expected);
            assertClose(pair.host, expected);
            assertThat(pair.authorizer.releases).isEqualTo("before-lease".equals(source) ? 0 : 1);
        }
    }

    @Test
    void expiredHandshakeAndLeaseCloseEvenWithoutTraffic() {
        try (var pair = new Pair()) {
            pair.connect();
            pair.advance(11);
            assertClose(pair.host, "ENT_REMOTE_LEASE_EXPIRED"); assertClose(pair.controller, "ENT_REMOTE_LEASE_EXPIRED");
            pair.connect(); pair.handshake(); pair.acquire();
            pair.advance(61);
            assertClose(pair.host, "ENT_REMOTE_LEASE_EXPIRED"); assertClose(pair.controller, "ENT_REMOTE_LEASE_EXPIRED");
            assertThat(pair.host.isActive()).isTrue();
        }
    }

    @Test
    void renewedLeaseSurvivesOldDeadlineAndOriginalTicket() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            for (int i = 0; i < 6; i++) {
                pair.advance(20);
                send(pair.controller, "connection.lease.renew", lease());
                read(pair.host); read(pair.controller);
            }
            pair.controller.writeInbound(relay(0));
            assertRelay(pair.host, LINK_ID, 0);
        }
    }

    @Test
    void relaySharesOneAuthorizationInBothDirectionsForAtMost250Millis() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            AtomicInteger hostChecks = new AtomicInteger();
            AtomicInteger controllerChecks = new AtomicInteger();
            pair.host.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> {
                hostChecks.incrementAndGet();
                return true;
            });
            pair.controller.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> {
                controllerChecks.incrementAndGet();
                return true;
            });

            int initial = pair.authorizer.peerChecks.get();
            for (int i = 0; i < 125; i++) {
                pair.controller.writeInbound(relay(i));
                assertRelay(pair.host, LINK_ID, i);
                pair.clock.now = pair.clock.now.plusMillis(1);
                pair.host.writeInbound(relay(i));
                assertRelay(pair.controller, LINK_ID, i);
                pair.clock.now = pair.clock.now.plusMillis(1);
            }
            assertThat(pair.authorizer.leaseChecks.get()).isOne();
            assertThat(pair.authorizer.peerChecks.get() - initial).isEqualTo(2);
            assertThat(hostChecks.get()).isOne();
            assertThat(controllerChecks.get()).isOne();

            pair.host.writeInbound(relay(125));
            assertRelay(pair.controller, LINK_ID, 125);
            assertThat(pair.authorizer.leaseChecks.get()).isEqualTo(2);
            assertThat(pair.authorizer.peerChecks.get() - initial).isEqualTo(4);
            assertThat(hostChecks.get()).isEqualTo(2);
            assertThat(controllerChecks.get()).isEqualTo(2);
        }
    }

    @Test
    void relayRejectsControllerSessionRevokedDuringHostValidation() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.host.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> {
                pair.controllerSession.set(false);
                return true;
            });

            pair.controller.writeInbound(relay(0));
            assertClose(pair.host, "ENT_REMOTE_UNAVAILABLE");
            assertThat(pair.controller.isActive()).isFalse();
            assertThat(pair.host.isActive()).isTrue();
        }
    }

    @Test
    void revokedSessionStopsDispatchAndClosesOnlyItsPeer() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.controllerSession.set(false);
            pair.controller.writeInbound(relay(0));
            assertClose(pair.host, "ENT_REMOTE_UNAVAILABLE");
            assertThat((Object) pair.controller.readOutbound()).isInstanceOf(CloseWebSocketFrame.class);
            assertThat(pair.controller.isActive()).isFalse();
            assertThat(pair.host.isActive()).isTrue();
        }
    }

    @Test
    void revokedIdleSessionClosesWithoutAnotherClientFrame() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.controllerSession.set(false);
            pair.advance(1);
            assertClose(pair.host, "ENT_REMOTE_UNAVAILABLE");
            assertThat((Object) pair.controller.readOutbound()).isInstanceOf(CloseWebSocketFrame.class);
            assertThat(pair.controller.isActive()).isFalse();
            assertThat(pair.host.isActive()).isTrue();
        }
    }

    @Test
    void unrelatedPeerCannotRenewOrCloseAnotherLink() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            EmbeddedChannel intruder = pair.channel("controller", "ctl_01ARZ3NDEKTSV4RRFFQ69G5FAW", new AtomicBoolean(true));
            try {
                send(intruder, "connection.lease.renew", lease());
                assertThat(read(intruder).path("payload").path("code").asText()).isEqualTo("ENT_REMOTE_LINK_NOT_FOUND");
                assertThat((Object) pair.host.readOutbound()).isNull();
                assertThat((Object) pair.controller.readOutbound()).isNull();
                pair.controller.writeInbound(relay(0));
                assertRelay(pair.host, LINK_ID, 0);
            } finally { intruder.finishAndReleaseAll(); }
        }
    }

    @Test
    void leaseRevocationStopsRenewalAndData() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.authorizer.leaseActive = false;
            send(pair.controller, "connection.lease.renew", lease());
            assertClose(pair.host, "ENT_REMOTE_LEASE_EXPIRED"); assertClose(pair.controller, "ENT_REMOTE_LEASE_EXPIRED");
            assertThat(pair.authorizer.renewals).isZero();
        }
    }

    @Test
    void wrongHostKeyCannotReceiveConnectRequest() {
        try (var pair = new Pair()) {
            pair.authorizer.ticketKey = Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[32]).replaceFirst("A", "B");
            pair.request();
            assertThat(read(pair.controller).path("payload").path("code").asText()).isEqualTo("ENT_AUTH_REQUIRED");
            assertThat((Object) pair.host.readOutbound()).isNull();
        }
    }

    @Test
    void replacingPeerKeepsReplacementAfterOldChannelCloses() {
        try (var pair = new Pair()) {
            pair.connect();
            EmbeddedChannel replacement = pair.channel("host", HOST_ID, new AtomicBoolean(true));
            try {
                assertThat((Object) pair.host.readOutbound()).isInstanceOf(CloseWebSocketFrame.class);
                assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
                send(replacement, "presence.update", "\"state\":\"READY\",\"remoteEnabled\":true,\"capabilities\":[\"remote.connect\"],\"lastSeenAt\":0");
                assertThat(pair.authorizer.presenceTime).isEqualTo(pair.clock.millis());
                assertThat(replacement.isActive()).isTrue();
            } finally { replacement.finishAndReleaseAll(); }
        }
    }

}
