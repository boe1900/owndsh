package com.owndsh.enterprise.remote;

import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class RemoteGatewayResumeTest extends RemoteGatewayFixture {
    private static String resume() {
        return lease() + ",\"deviceId\":\"" + HOST_ID + "\",\"controllerId\":\"" + CONTROLLER_ID + "\"";
    }

    @Test
    void controllerLossAllowsReattachmentWithRotationOnlyAfterHostConfirmation() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.controller.close();
            assertClose(pair.host, "ENT_REMOTE_NETWORK");
            assertThat(pair.authorizer.releases).isZero();
            var replacement = pair.channel("controller", CONTROLLER_ID, new AtomicBoolean(true));
            try {
                send(replacement, "connection.resume", resume());
                var request = read(pair.host);
                assertThat(request.path("type").asText()).isEqualTo("connection.resume");
                assertThat(request.path("payload")).isEqualTo(JSON.readTree("{" + resume() + "}"));
                assertThat(pair.authorizer.rotatedLease).isNull();
                assertThat((Object) replacement.readOutbound()).isNull();
                send(pair.host, "connection.resume.accept", lease());
                var resumed = read(pair.host);
                assertThat(read(replacement)).isEqualTo(resumed);
                assertThat(resumed.path("type").asText()).isEqualTo("connection.resumed");
                assertThat(resumed.at("/payload/linkId").asText()).isEqualTo(LINK_ID);
                assertThat(resumed.at("/payload/leaseId").asText()).isEqualTo(LEASE_ID);
                assertThat(resumed.at("/payload/nextLeaseId").asText()).isEqualTo(pair.authorizer.rotatedLease).isNotEqualTo(LEASE_ID);
                assertThat(resumed.at("/payload/expiresAt").asLong()).isEqualTo(pair.clock.millis() + 60_000);
                send(replacement, "connection.lease.renew", lease());
                send(replacement, "connection.lease.release", lease());
                assertThat(pair.authorizer.releases).isZero();
                assertThat(pair.authorizer.renewals).isZero();
                send(replacement, "connection.lease.renew", lease().replace(LEASE_ID, pair.authorizer.rotatedLease));
                assertThat(read(pair.host)).isEqualTo(read(replacement));
                replacement.writeInbound(relay(0));
                assertClose(pair.host, "ENT_REMOTE_PROTOCOL_ERROR");
                assertClose(replacement, "ENT_REMOTE_PROTOCOL_ERROR");
            } finally { replacement.finishAndReleaseAll(); }
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"timeout", "stale", "revoked", "policy", "controller", "extra", "reject"})
    void cannotResumeWithoutCurrentHostApproval(String reason) {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.gateway.drain();
            assertClose(pair.host, "ENT_REMOTE_NETWORK");
            assertClose(pair.controller, "ENT_REMOTE_NETWORK");
            assertThat(pair.authorizer.releases).isZero();
            pair.gateway.accepting();
            send(pair.controller, "connection.resume", resume());
            assertThat(read(pair.host).path("type").asText()).isEqualTo("connection.resume");
            switch (reason) {
                case "timeout" -> pair.advance(6);
                case "stale" -> send(pair.host, "connection.resume.accept", lease().replace(LEASE_ID, LEASE_ID + "x"));
                case "controller" -> send(pair.controller, "connection.resume.accept", lease());
                case "extra" -> send(pair.host, "connection.resume.accept", lease() + ",\"extra\":true");
                case "reject" -> {
                    send(pair.host, "connect.reject", link() + ",\"code\":\"ENT_REMOTE_UNAVAILABLE\",\"message\":\"no link\"");
                    assertThat(read(pair.controller).path("type").asText()).isEqualTo("connect.reject");
                }
                default -> {
                    pair.authorizer.relayOnly = "policy".equals(reason);
                    pair.authorizer.leaseActive = !"revoked".equals(reason);
                    send(pair.host, "connection.resume.accept", lease());
                }
            }
            assertThat(read(pair.host).path("kind").asText()).isEqualTo("close");
            assertThat(read(pair.controller).path("kind").asText()).isEqualTo("close");
            assertThat(pair.authorizer.rotatedLease).isNull();
            assertThat(pair.gateway.currentConnection(HOST_ID)).isEmpty();
        }
    }

    @Test
    void resumeIsDistinctFromConnectAndFailsClosedOnAuthorizationErrors() {
        try (var pair = new Pair()) {
            send(pair.controller, "connection.resume", resume().replace(LEASE_ID, LEASE_ID + "x"));
            assertThat(read(pair.controller).at("/payload/code").asText()).isEqualTo("ENT_REMOTE_LEASE_EXPIRED");
            send(pair.controller, "connect.request", request(HOST_ID, CONTROLLER_ID, LINK_ID)
                + ",\"resume\":true,\"leaseId\":\"" + LEASE_ID + "\"");
            assertThat(read(pair.host).path("type").asText()).isEqualTo("connect.request");
            pair.handshake(); pair.acquire();
            pair.authorizer.leaseCheck = () -> { throw new IllegalStateException("unavailable"); };
            pair.advance(1);
            CloseWebSocketFrame close = pair.controller.readOutbound();
            try { assertThat(close.statusCode()).isEqualTo(RemoteProtocol.CLOSE_AUTH_UNAVAILABLE); }
            finally { close.release(); }
            assertClose(pair.host, "ENT_REMOTE_CLOSED");
            assertThat(pair.authorizer.releases).isOne();
        }
    }
}
