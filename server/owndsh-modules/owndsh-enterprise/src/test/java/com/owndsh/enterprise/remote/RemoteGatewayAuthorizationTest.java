package com.owndsh.enterprise.remote;

import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class RemoteGatewayAuthorizationTest extends RemoteGatewayFixture {
    private static void warm(Pair pair) {
        pair.connect();
        pair.handshake();
        pair.acquire();
        pair.controller.writeInbound(relay(0));
        assertRelay(pair.host, LINK_ID, 0);
    }

    @ParameterizedTest
    @ValueSource(strings = {"revoke", "takeover", "renew", "idle"})
    void freshProofDoesNotDelayControlOrPeriodicRevocation(String event) {
        try (var pair = new Pair()) {
            warm(pair);
            pair.authorizer.leaseActive = false;
            switch (event) {
                case "revoke" -> pair.gateway.closeRevokedLink(LINK_ID);
                case "takeover" -> pair.gateway.disconnect(HOST_ID, LINK_ID);
                case "renew" -> send(pair.controller, "connection.lease.renew", lease());
                case "idle" -> {
                    // Fire the periodic task without advancing proof age.
                    pair.controller.advanceTimeBy(1, java.util.concurrent.TimeUnit.SECONDS);
                    pair.controller.runScheduledPendingTasks();
                }
            }
            String code = "takeover".equals(event) ? "ENT_REMOTE_TAKEN_OVER" : "ENT_REMOTE_LEASE_EXPIRED";
            assertClose(pair.host, code);
            assertClose(pair.controller, code);
            pair.controller.writeInbound(relay(1));
            assertThat((Object) pair.host.readOutbound()).isNull();
            assertThat(pair.authorizer.renewals).isZero();
            assertThat(pair.authorizer.releases).isOne();
        }
    }

    @Test
    void aNewLinkCannotInheritAProofEvenWhenIdentifiersAndPeersMatch() {
        try (var pair = new Pair()) {
            warm(pair);
            send(pair.controller, "connection.lease.release", lease());
            assertClose(pair.host, "ENT_REMOTE_CLOSED");
            assertClose(pair.controller, "ENT_REMOTE_CLOSED");
            pair.connect(); pair.handshake(); pair.acquire();
            pair.authorizer.leaseActive = false;
            pair.controller.writeInbound(relay(0));
            assertClose(pair.host, "ENT_REMOTE_LEASE_EXPIRED");
            assertClose(pair.controller, "ENT_REMOTE_LEASE_EXPIRED");
        }
    }

    @Test
    void aFreshProofCannotExtendTheLeaseDeadline() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.clock.now = pair.clock.now.plusMillis(59_999);
            pair.controller.writeInbound(relay(0));
            assertRelay(pair.host, LINK_ID, 0);
            pair.clock.now = pair.clock.now.plusMillis(1);
            pair.host.writeInbound(relay(0));
            assertClose(pair.host, "ENT_REMOTE_LEASE_EXPIRED");
            assertClose(pair.controller, "ENT_REMOTE_LEASE_EXPIRED");
            assertThat(pair.authorizer.leaseChecks.get()).isOne();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"expired", "unavailable", "slow", "session"})
    void firstFrameAtExpiryRequiresFreshAuthorization(String event) {
        try (var pair = new Pair()) {
            warm(pair);
            pair.clock.now = pair.clock.now.plusMillis(250);
            switch (event) {
                case "expired" -> pair.authorizer.leaseActive = false;
                case "unavailable" -> pair.authorizer.leaseCheck = () -> { throw new IllegalStateException(); };
                case "slow" -> pair.authorizer.leaseCheck = () -> pair.clock.now = pair.clock.now.plusMillis(250);
                case "session" -> pair.controllerSession.set(false);
            }
            var frame = relay(1);
            pair.controller.writeInbound(frame);
            assertThat(frame.refCnt()).isZero();
            assertThat(pair.gateway.currentConnection(HOST_ID)).isEmpty();
            if ("expired".equals(event)) {
                assertClose(pair.host, "ENT_REMOTE_LEASE_EXPIRED");
                assertClose(pair.controller, "ENT_REMOTE_LEASE_EXPIRED");
            } else {
                boolean revoked = "session".equals(event);
                assertClose(pair.host, revoked ? "ENT_REMOTE_UNAVAILABLE" : "ENT_REMOTE_CLOSED");
                CloseWebSocketFrame close = pair.controller.readOutbound();
                try {
                    assertThat(close.statusCode()).isEqualTo(revoked
                        ? RemoteProtocol.CLOSE_DEVICE_REVOKED : RemoteProtocol.CLOSE_AUTH_UNAVAILABLE);
                } finally { close.release(); }
            }
            assertThat(pair.authorizer.releases).isOne();
        }
    }
}
