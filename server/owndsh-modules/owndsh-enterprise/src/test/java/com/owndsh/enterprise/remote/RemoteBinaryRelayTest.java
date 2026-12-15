package com.owndsh.enterprise.remote;

import io.netty.buffer.ByteBufUtil;
import io.netty.buffer.Unpooled;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.HexFormat;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class RemoteBinaryRelayTest extends RemoteGatewayFixture {
    private static final String FIXTURE_ID = "rln_01J8K8M4QJ9K4Y5W8R1T2P3N4M";

    @Test
    void forwardsSharedWireFixtureWithoutCopyingOrAdvancingItsReaderIndex() {
        byte[] fixture = HexFormat.of().parseHex(
            "4f02726c6e5f30314a384b384d34514a394b34593557385231543250334e344d0000000000000007000102030405060708090a0b0c0d0e0f10");
        assertThat(relayBytes(FIXTURE_ID, 7, 17)).isEqualTo(fixture);
        try (var pair = new Pair(null, HOST_ID, CONTROLLER_ID, FIXTURE_ID)) {
            pair.connect(); pair.handshake(); pair.acquire();
            for (int seq = 0; seq < 7; seq++) {
                pair.controller.writeInbound(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(relayBytes(FIXTURE_ID, seq, 17))));
                assertRelay(pair.host, FIXTURE_ID, seq);
            }
            var buffer = Unpooled.buffer().writeByte(99).writeBytes(fixture).skipBytes(1);
            var inbound = new BinaryWebSocketFrame(buffer);
            pair.controller.writeInbound(inbound);
            BinaryWebSocketFrame forwarded = pair.host.readOutbound();
            try {
                assertThat(forwarded).isSameAs(inbound);
                assertThat(ByteBufUtil.getBytes(forwarded.content())).isEqualTo(fixture);
            } finally { forwarded.release(); }
            assertThat(inbound.refCnt()).isZero();
            pair.host.writeInbound(new TextWebSocketFrame(
                "{\"v\":1,\"kind\":\"close\"," + pair.link() + ",\"seq\":0,\"code\":\"ENT_REMOTE_CLOSED\"}"));
            assertClose(pair.controller, "ENT_REMOTE_CLOSED");
            assertThat(read(pair.host).path("seq").asLong()).isEqualTo(8);
            assertThat(pair.authorizer.releases).isOne();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"magic", "version", "link", "sequence", "unsigned", "short", "oversize", "partial"})
    void rejectsMalformedBinaryBeforeRoutingAndReleasesInput(String violation) {
        byte[] wire = relayBytes(LINK_ID, 0, switch (violation) {
            case "short" -> 16;
            case "oversize" -> 65_537;
            default -> 17;
        });
        switch (violation) {
            case "magic" -> wire[0] = 0;
            case "version" -> wire[1] = 1;
            case "link" -> wire[6] = 'O';
            case "sequence" -> wire[33] = 0x20;
            case "unsigned" -> wire[32] = (byte) 0x80;
        }
        var frame = new BinaryWebSocketFrame(!"partial".equals(violation), 0, Unpooled.wrappedBuffer(wire));
        try (var pair = new Pair()) {
            pair.connect(); pair.handshake(); pair.acquire();
            pair.controller.writeInbound(frame);
            assertThat(frame.refCnt()).isZero();
            assertRejected(pair.controller, "oversize".equals(violation) ? 4409 : 4400);
            assertClose(pair.host, "ENT_REMOTE_CLOSED");
            assertThat(pair.authorizer.releases).isOne();
        }
    }

    @Test
    void acceptsLargestSafeSequenceButStillRequiresHello() {
        try (var pair = new Pair()) {
            var unregistered = new EmbeddedChannel(new RemoteWebSocketHandler(JSON, RemoteProtocol.MAX_FRAME_BYTES, pair.gateway));
            try {
                unregistered.writeInbound(relay(9_007_199_254_740_991L));
                assertRejected(unregistered, 4001);
            } finally { unregistered.finishAndReleaseAll(); }
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "\"kind\":\"data\",\"seq\":0,\"payload\":\"AAECAwQ=\"",
        "\"kind\":\"ping\",\"seq\":0",
        "\"kind\":\"close\",\"seq\":0,\"code\":\"done\",\"payload\":\"\"",
        "\"kind\":\"close\",\"seq\":9007199254740992,\"code\":\"done\"",
        "\"kind\":\"close\",\"seq\":0,\"code\":\"12345678901234567890123456789012345678901234567890123456789012345\"",
        "\"kind\":\"close\",\"seq\":0"
    })
    void rejectsLegacyDataPingAndInvalidClose(String fields) {
        try (var pair = new Pair()) {
            pair.controller.writeInbound(new TextWebSocketFrame("{\"v\":1," + link() + "," + fields + "}"));
            assertRejected(pair.controller, 4400);
        }
    }

    private static void assertRejected(EmbeddedChannel channel, int code) {
        CloseWebSocketFrame frame = channel.readOutbound();
        try { assertThat(frame.statusCode()).isEqualTo(code); }
        finally { frame.release(); }
    }
}
