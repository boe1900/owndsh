package com.owndsh.enterprise.remote;

import io.netty.buffer.Unpooled;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class RemoteGatewayOutboundTest extends RemoteGatewayFixture {
    @Test
    void frameBudgetIncludesEveryPendingWriteAndOnlyStopsTheSlowCarrier() {
        try (var pair = new Pair(); var healthy = new Pair(pair, "9002",
            "ctl_01ARZ3NDEKTSV4RRFFQ69G5FAW", "rln_01ARZ3NDEKTSV4RRFFQ69G5FAW")) {
            pair.connect(); pair.handshake(); pair.acquire();
            healthy.connect(); healthy.handshake(); healthy.acquire();
            RemotePendingWrites pending = hold(pair.host);
            pending.holdClose = true;
            pair.host.freezeTime();
            for (int i = 0; i < 256; i++) relay(pair, i);
            assertThat(pending.binaryCount()).isEqualTo(256);
            assertThat(pair.host.isActive()).isTrue();
            relay(pair, 256);
            assertThat(pending.binaryCount()).isEqualTo(256);
            assertThat(pending.closes).isEqualTo(1);
            assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
            assertThat(pair.controller.isActive()).isTrue();
            assertThat(pair.authorizer.releases).isEqualTo(1);
            healthy.controller.writeInbound(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(relayBytes(healthy.linkId, 0, 17))));
            assertRelay(healthy.host, healthy.linkId, 0);
            send(pair.host, "presence.update", "\"state\":\"READY\"");
            assertThat(pending.closes).isEqualTo(1);
            pair.host.advanceTimeBy(999, TimeUnit.MILLISECONDS);
            pair.host.runScheduledPendingTasks();
            assertThat(pair.host.isActive()).isTrue();
            pair.host.advanceTimeBy(1, TimeUnit.MILLISECONDS);
            pair.host.runScheduledPendingTasks();
            assertThat(pair.host.isActive()).isFalse();
            assertReleased(pending);
        }
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 1})
    void binaryByteBudgetIncludesRelayAndWebSocketHeadersAndReleasesOverflow(int excess) {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            RemotePendingWrites pending = hold(pair.host);
            int payload = 65_536 - 40 - 10;
            for (int i = 0; i < 63; i++) {
                var frame = new BinaryWebSocketFrame(Unpooled.wrappedBuffer(relayBytes(LINK_ID, i, payload)));
                pair.controller.writeInbound(frame);
                assertThat(pending.writes.get(i).frame()).isSameAs(frame);
                assertThat(frame.refCnt()).isOne();
            }
            var last = new BinaryWebSocketFrame(Unpooled.wrappedBuffer(relayBytes(LINK_ID, 63, payload + excess)));
            pair.controller.writeInbound(last);
            if (excess == 0) {
                assertThat(pending.writes.stream().mapToLong(write -> write.frame().content().readableBytes() + 10).sum())
                    .isEqualTo(4 * 1024 * 1024);
                pending.writes.getFirst().succeed();
                pair.controller.writeInbound(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(relayBytes(LINK_ID, 64, payload))));
                assertThat(pending.binaryCount()).isEqualTo(65);
                var overflow = relay(65);
                pair.controller.writeInbound(overflow);
                assertThat(overflow.refCnt()).isZero();
            } else {
                assertThat(last.refCnt()).isZero();
                assertThat(pending.binaryCount()).isEqualTo(63);
            }
            assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
            assertReleased(pending);
        }
    }

    @Test
    void successfulFuturesReturnFrameCapacityWithoutWaitingForWritability() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            RemotePendingWrites pending = hold(pair.host);
            for (int i = 0; i < 256; i++) relay(pair, i);
            pair.host.unsafe().outboundBuffer().setUserDefinedWritability(1, false);
            for (int i = 0; i < 32; i++) pending.writes.get(i).succeed();
            for (int i = 256; i < 288; i++) relay(pair, i);
            assertThat(pending.binaryCount()).isEqualTo(288);
            assertThat(pair.host.isActive()).isTrue();
            relay(pair, 288);
            assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
            assertThat(pending.closes).isEqualTo(1);
            assertReleased(pending);
        }
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void synchronousLeaseAckFailureStopsBroadcastAndReleasesLeaseOnce(boolean failBoth) {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake();
            RemotePendingWrites host = hold(pair.host);
            host.failText = true;
            RemotePendingWrites controller = failBoth ? hold(pair.controller) : null;
            if (controller != null) controller.failText = true;
            send(pair.controller, "connection.lease.acquire", lease());
            assertThat(pair.host.isActive()).isFalse();
            assertThat(pair.authorizer.releases).isEqualTo(1);
            if (failBoth) {
                assertThat(pair.controller.isActive()).isFalse();
                assertThat(controller.textCount()).isEqualTo(1);
                assertReleased(controller);
            } else {
                assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
                assertThat((Object) pair.controller.readOutbound()).isNull();
                assertThat(pair.controller.isActive()).isTrue();
            }
            pair.advance(61);
            assertThat(pair.authorizer.releases).isEqualTo(1);
            assertThat(host.textCount()).isEqualTo(1);
            assertReleased(host);
        }
    }

    @Test
    void outboundHandlerExceptionBecomesOneTerminalFailureWithoutDoubleRelease() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            RemotePendingWrites pending = hold(pair.host);
            pending.throwBinary = true;
            relay(pair, 0);
            assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
            assertThat(pair.host.isActive()).isFalse();
            assertThat(pending.closes).isEqualTo(1);
            assertReleased(pending);
        }
    }

    @Test
    void lateFailedPromiseCannotCloseReplacementOrItsNewLink() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            RemotePendingWrites old = hold(pair.host);
            old.keepPendingOnClose = true;
            relay(pair, 0);
            EmbeddedChannel replacement = pair.channel("host", HOST_ID, new AtomicBoolean(true));
            try {
                assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
                pair.request();
                assertThat(read(pair.controller).path("payload").path("code").asText()).isEqualTo("ENT_REMOTE_UNAVAILABLE");
                send(replacement, "presence.update", "\"state\":\"READY\",\"remoteEnabled\":true,\"capabilities\":[\"remote.connect\"]");
                pair.request();
                assertThat(read(replacement).path("type").asText()).isEqualTo("connect.request");
                old.writes.getFirst().fail();
                assertThat(replacement.isActive()).isTrue();
                send(replacement, "connect.accept", link() + ",\"expiresAt\":0" + handshake(48));
                assertThat(read(pair.controller).path("type").asText()).isEqualTo("connect.accept");
                assertThat(pair.authorizer.releases).isEqualTo(1);
                assertReleased(old);
            } finally { replacement.finishAndReleaseAll(); old.failPending(); }
        }
    }

    @Test
    void asynchronousWriteFailureAndChannelCloseSettleAllOwnedFrames() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            RemotePendingWrites pending = hold(pair.host);
            for (int i = 0; i < 5; i++) relay(pair, i);
            pending.writes.get(2).fail();
            assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
            assertThat(pair.authorizer.releases).isEqualTo(1);
            assertThat(pending.closes).isEqualTo(1);
            assertThat(pair.host.isActive()).isFalse();
            assertReleased(pending);
        }
    }

    @Test
    void authorizationRevocationRejectsNewDataWhileAcceptedFramesAreInFlight() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            RemotePendingWrites pending = hold(pair.host);
            relay(pair, 0);
            pair.controller.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> false);
            relay(pair, 1);
            assertThat(pending.writes).hasSize(2);
            assertThat(pending.writes.get(0).frame()).isInstanceOf(BinaryWebSocketFrame.class);
            assertThat(pending.writes.get(0).frame().content().getLong(32)).isZero();
            assertThat(JSON.readTree(((TextWebSocketFrame) pending.writes.get(1).frame()).text()).path("kind").asText()).isEqualTo("close");
            CloseWebSocketFrame close = pair.controller.readOutbound();
            try { assertThat(close.statusCode()).isEqualTo(4003); }
            finally { close.release(); }
            assertThat(pair.controller.isActive()).isFalse();
            assertThat(pair.host.isActive()).isTrue();
            pending.writes.get(0).succeed();
            pending.writes.get(1).succeed();
            assertReleased(pending);
        }
    }

    @Test
    void channelInactiveReleasesHeldWritesWithoutClosingHealthyPeer() {
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            RemotePendingWrites pending = hold(pair.host);
            relay(pair, 0);
            pair.host.close();
            assertClose(pair.controller, "ENT_REMOTE_UNAVAILABLE");
            assertThat(pair.controller.isActive()).isTrue();
            assertThat(pair.authorizer.releases).isEqualTo(1);
            assertReleased(pending);
        }
    }

    @Test
    void unauthenticatedChannelSubmitsOnlyOneCloseAndClosesWhenItCompletes() {
        try (var pair = new Pair()) {
            RemotePendingWrites pending = new RemotePendingWrites();
            pending.holdClose = true;
            EmbeddedChannel unauthenticated = new EmbeddedChannel(pending,
                new RemoteWebSocketHandler(JSON, RemoteProtocol.MAX_FRAME_BYTES, pair.gateway));
            try {
                send(unauthenticated, "hello", hello("host", "9002"));
                send(unauthenticated, "hello", hello("host", "9002"));
                assertThat(pending.closes).isEqualTo(1);
                assertThat(pending.textCount()).isZero();
                assertThat(((CloseWebSocketFrame) pending.writes.getFirst().frame()).statusCode()).isEqualTo(4001);
                assertThat(unauthenticated.isActive()).isTrue();
                pending.writes.getFirst().succeed();
                assertThat(unauthenticated.isActive()).isFalse();
                unauthenticated.advanceTimeBy(2, TimeUnit.SECONDS);
                unauthenticated.runScheduledPendingTasks();
                assertThat(pending.closes).isEqualTo(1);
                assertReleased(pending);
            } finally { unauthenticated.finishAndReleaseAll(); }
        }
    }

    private static RemotePendingWrites hold(EmbeddedChannel channel) {
        RemotePendingWrites pending = new RemotePendingWrites();
        channel.pipeline().addFirst(pending);
        return pending;
    }

    private static void relay(Pair pair, int sequence) { pair.controller.writeInbound(relay(sequence)); }
}
