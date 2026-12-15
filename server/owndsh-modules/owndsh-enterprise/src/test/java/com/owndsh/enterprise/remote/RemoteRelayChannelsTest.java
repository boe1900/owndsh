package com.owndsh.enterprise.remote;

import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class RemoteRelayChannelsTest extends RemoteGatewayFixture {
    static String splitRequest() {
        return request(HOST_ID, CONTROLLER_ID, LINK_ID) + ",\"splitRelay\":true";
    }

    private static String requestBinding(Pair pair) {
        send(pair.controller, "connect.request", splitRequest() + ",\"bindingId\":\"untrusted\"");
        return read(pair.host).at("/payload/bindingId").asText();
    }

    private static String acceptBinding(Pair pair) {
        send(pair.host, "connect.accept", link() + handshake(48) + ",\"bindingId\":\"untrusted\"");
        return read(pair.controller).at("/payload/bindingId").asText();
    }

    static String attachment(String role, String binding) {
        return link() + ",\"bindingId\":\"" + binding + "\",\"role\":\"" + role + "\",\"deviceId\":\"" + HOST_ID
            + "\",\"protocolSha256\":\"" + RemoteProtocol.PROTOCOL_SHA256 + "\"";
    }

    private static EmbeddedChannel socket(Pair pair) {
        var channel = new EmbeddedChannel(new RemoteWebSocketHandler(JSON, RemoteProtocol.MAX_FRAME_BYTES, pair.gateway));
        channel.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> true);
        channel.attr(RemoteUpgradeAuthHandler.PEER_IDENTITY).set(pair.host.attr(RemoteUpgradeAuthHandler.PEER_IDENTITY).get());
        return channel;
    }

    @ParameterizedTest
    @ValueSource(strings = {"role", "binding", "device", "duplicate", "session", "identity", "extra", "version"})
    void invalidAttachmentCannotDisplaceAnEndpoint(String reason) {
        try (var pair = new Pair()) {
            String hostId = requestBinding(pair);
            String controllerId = acceptBinding(pair);
            var host = socket(pair);
            var invalid = socket(pair);
            var controller = socket(pair);
            try {
                send(host, "relay.attach", attachment("host", hostId));
                if (reason.equals("session")) invalid.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> false);
                if (reason.equals("identity")) invalid.attr(RemoteUpgradeAuthHandler.PEER_IDENTITY)
                    .set(new RemotePeerIdentity("tenant", 2, "harness", "other"));
                String valid = attachment("controller", controllerId);
                send(invalid, "relay.attach", switch (reason) {
                    case "role" -> valid.replace("controller", "admin");
                    case "binding" -> valid.replace(controllerId, hostId);
                    case "device" -> valid.replace(HOST_ID, "9002");
                    case "duplicate" -> attachment("host", hostId);
                    case "extra" -> valid + ",\"extra\":true";
                    case "version" -> valid.replace(RemoteProtocol.PROTOCOL_SHA256, "old");
                    default -> valid;
                });
                CloseWebSocketFrame close = invalid.readOutbound();
                try { assertThat(close.statusCode()).isIn(RemoteProtocol.CLOSE_AUTH_REQUIRED, RemoteProtocol.CLOSE_PROTOCOL_ERROR); }
                finally { close.release(); }
                assertThat((Object) host.readOutbound()).isNull();
                send(controller, "relay.attach", valid);
                assertThat(read(host).path("type").asText()).isEqualTo("relay.ready");
                assertThat(read(controller).path("type").asText()).isEqualTo("relay.ready");
            } finally { invalid.finishAndReleaseAll(); host.finishAndReleaseAll(); controller.finishAndReleaseAll(); }
        }
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void eitherEndpointMayArriveFirstButOnlyThePairGetsALease(boolean hostFirst) {
        try (var pair = new Pair()) {
            String first = requestBinding(pair);
            assertThat(first).hasSize(36).isNotEqualTo("untrusted");
            var host = socket(pair);
            var controller = socket(pair);
            try {
                if (hostFirst) send(host, "relay.attach", attachment("host", first));
                String second = acceptBinding(pair);
                assertThat(second).hasSize(36).isNotEqualTo(first);
                if (!hostFirst) send(controller, "relay.attach", attachment("controller", second));
                assertThat(pair.authorizer.acquiredLease).isNull();
                assertThat((Object) host.readOutbound()).isNull();
                assertThat((Object) controller.readOutbound()).isNull();
                if (hostFirst) send(controller, "relay.attach", attachment("controller", second));
                else send(host, "relay.attach", attachment("host", first));
                var ready = read(host);
                assertThat(ready).isEqualTo(read(controller));
                assertThat(ready.at("/payload/leaseId").asText()).isEqualTo(pair.authorizer.acquiredLease)
                    .isNotEqualTo(first).isNotEqualTo(second);
                assertThat(ready.at("/payload/expiresAt").asLong()).isEqualTo(pair.clock.millis() + 60_000);
                assertThat((Object) pair.controller.readOutbound()).isNull();
            } finally { host.finishAndReleaseAll(); controller.finishAndReleaseAll(); }
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"timeout", "closed", "earlyData", "revoked", "denied", "expiredSession", "explicitAcquire"})
    void incompleteOrRejectedPairsReleaseTheirReservationWithoutLeasing(String reason) {
        try (var pair = new Pair()) {
            var host = socket(pair);
            var controller = socket(pair);
            try {
                send(host, "relay.attach", attachment("host", requestBinding(pair)));
                String second = acceptBinding(pair);
                switch (reason) {
                    case "timeout" -> pair.advance(11);
                    case "closed" -> host.close();
                    case "earlyData" -> host.writeInbound(relay(0));
                    case "explicitAcquire" -> send(pair.controller, "connection.lease.acquire", lease());
                    default -> {
                        if (reason.equals("revoked")) pair.authorizer.revoked.add(LINK_ID);
                        if (reason.equals("denied")) pair.authorizer.denyLease = true;
                        if (reason.equals("expiredSession")) host.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> false);
                        send(controller, "relay.attach", attachment("controller", second));
                    }
                }
                assertThat(pair.authorizer.acquiredLease).isNull();
                assertThat(pair.authorizer.releases).isZero();
                assertThat(pair.gateway.currentConnection(HOST_ID)).isEmpty();
            } finally { host.finishAndReleaseAll(); controller.finishAndReleaseAll(); }
        }
    }

    @Test
    void aHotPairRefreshesOnceBeforeExpiryAndNeverForwardsAfterRevocation() {
        try (var pair = new Pair()) {
            String hostId = requestBinding(pair);
            String controllerId = acceptBinding(pair);
            var host = socket(pair);
            var controller = socket(pair);
            try {
                send(host, "relay.attach", attachment("host", hostId));
                send(controller, "relay.attach", attachment("controller", controllerId));
                read(host); read(controller);
                pair.host.runPendingTasks();
                controller.writeInbound(relay(0));
                assertRelay(host, LINK_ID, 0);
                int checks = pair.authorizer.leaseChecks.get();
                pair.clock.now = pair.clock.now.plusMillis(185);
                controller.writeInbound(relay(1));
                assertRelay(host, LINK_ID, 1);
                pair.host.runPendingTasks();
                assertThat(pair.authorizer.leaseChecks.get()).isEqualTo(checks + 1);
                pair.clock.now = pair.clock.now.plusMillis(75);
                host.writeInbound(relay(0));
                assertRelay(controller, LINK_ID, 0);
                assertThat(pair.authorizer.leaseChecks.get()).isEqualTo(checks + 1);
                pair.authorizer.leaseActive = false;
                pair.clock.now = pair.clock.now.plusMillis(180);
                controller.writeInbound(relay(2));
                CloseWebSocketFrame close = host.readOutbound();
                try { assertThat(close.statusCode()).isEqualTo(RemoteProtocol.CLOSE_AUTH_UNAVAILABLE); }
                finally { close.release(); }
            } finally { host.finishAndReleaseAll(); controller.finishAndReleaseAll(); }
        }
    }

    @Test
    void dataDoesNotResetItsSequenceWhenControlReconnects() {
        try (var pair = new Pair()) {
            String hostId = requestBinding(pair);
            String controllerId = acceptBinding(pair);
            var host = socket(pair);
            var controller = socket(pair);
            try {
                send(host, "relay.attach", attachment("host", hostId));
                send(controller, "relay.attach", attachment("controller", controllerId));
                read(host); read(controller);
                controller.writeInbound(relay(0));
                assertRelay(host, LINK_ID, 0);
                pair.controller.close();
                assertClose(pair.host, "ENT_REMOTE_NETWORK");
                host.writeInbound(relay(0));
                assertRelay(controller, LINK_ID, 0);
                var next = pair.channel("controller", CONTROLLER_ID, pair.controllerSession);
                try {
                    String active = lease().replace(LEASE_ID, pair.authorizer.acquiredLease);
                    send(next, "connection.resume", active + ",\"deviceId\":\"" + HOST_ID + "\",\"controllerId\":\"" + CONTROLLER_ID + "\"");
                    read(pair.host);
                    send(pair.host, "connection.resume.accept", active);
                    assertThat(read(pair.host).path("type").asText()).isEqualTo("connection.resumed");
                    read(next);
                    controller.writeInbound(relay(1));
                    assertRelay(host, LINK_ID, 1);
                    controller.writeInbound(relay(1));
                    assertClose(host, "ENT_REMOTE_PROTOCOL_ERROR");
                    assertClose(controller, "ENT_REMOTE_PROTOCOL_ERROR");
                } finally { next.finishAndReleaseAll(); }
            } finally { host.finishAndReleaseAll(); controller.finishAndReleaseAll(); }
        }
    }
}
