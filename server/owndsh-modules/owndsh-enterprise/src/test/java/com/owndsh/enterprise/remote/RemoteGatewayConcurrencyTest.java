package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.RemoteNettyServerLifecycleTest.RelayListener;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Clock;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class RemoteGatewayConcurrencyTest extends RemoteGatewayFixture {
    private static final String OTHER_HOST = "9002";
    private static final String OTHER_CONTROLLER = "ctl_01ARZ3NDEKTSV4RRFFQ69G5FAW";
    private static final String OTHER_LINK = "rln_01ARZ3NDEKTSV4RRFFQ69G5FAW";

    @Test
    void unrelatedWebSocketsProgressInOrderDuringBlockedRenewal() throws Exception {
        var auth = new FakeAuthorizer(Clock.systemUTC());
        var gateway = new RemoteGateway(JSON, auth);
        var props = new RemoteNettyProperties();
        props.setEnabled(true);
        props.setBindAddress("127.0.0.1");
        props.setPort(RemoteNettyServerLifecycleTest.freePort());
        var uri = URI.create("ws://127.0.0.1:" + props.getPort() + RemoteProtocol.WEBSOCKET_PATH);
        var server = new RemoteNettyServerLifecycle(props, JSON,
            token -> Optional.of(new RemotePeerIdentity("tenant", 1, "harness", token)), gateway, Set.of(), "test");
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        server.start();
        try (var client = HttpClient.newHttpClient()) {
            var slow = new Connection();
            var fast = new Connection();
            try {
                slow.open(client, uri, HOST_ID, CONTROLLER_ID, LINK_ID);
                fast.open(client, uri, OTHER_HOST, OTHER_CONTROLLER, OTHER_LINK);
                auth.beforeRenew = () -> {
                    entered.countDown();
                    try {
                        if (!release.await(10, TimeUnit.SECONDS)) throw new AssertionError("renewal stalled");
                    } catch (InterruptedException interrupted) { throw new AssertionError(interrupted); }
                };
                slow.controller.sendText(control("connection.lease.renew", lease()), true).join();
                assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();
                for (int i = 0; i < 64; i++) {
                    fast.controller.sendBinary(ByteBuffer.wrap(relayBytes(OTHER_LINK, i, 200)), true).join();
                }
                for (int i = 0; i < 64; i++) {
                    assertThat(fast.hostInbox.binary.poll(3, TimeUnit.SECONDS)).isEqualTo(relayBytes(OTHER_LINK, i, 200));
                }
                gateway.closeRevokedLink(OTHER_LINK);
                assertThat(JSON.readTree(fast.hostInbox.text.poll(3, TimeUnit.SECONDS)).path("code").asText())
                    .isEqualTo("ENT_REMOTE_LEASE_EXPIRED");
                release.countDown();
                slow.hostInbox.expectType("connection.lease.renew");
                slow.controllerInbox.expectType("connection.lease.renew");
            } finally {
                release.countDown();
                fast.close();
                slow.close();
            }
        } finally { server.stop(); }
    }

    @Test
    void twoControllersCannotBothReserveTheSameHost() throws Exception {
        try (var one = new Pair(); var two = new Pair(one, OTHER_HOST, OTHER_CONTROLLER, OTHER_LINK);
             var pool = Executors.newFixedThreadPool(2)) {
            var start = new CountDownLatch(1);
            var a = pool.submit(() -> { start.await(); one.request(); return null; });
            var b = pool.submit(() -> {
                start.await();
                send(two.controller, "connect.request", request(HOST_ID, OTHER_CONTROLLER, OTHER_LINK));
                return null;
            });
            start.countDown();
            a.get(5, TimeUnit.SECONDS);
            b.get(5, TimeUnit.SECONDS);
            var winner = read(one.host).at("/payload/linkId").asText();
            assertThat(winner).isIn(LINK_ID, OTHER_LINK);
            assertThat(one.gateway.currentConnection(HOST_ID)).contains(winner);
            assertThat((Object) one.host.readOutbound()).isNull();
            assertThat(read(winner.equals(LINK_ID) ? two.controller : one.controller)
                .at("/payload/code").asText()).isEqualTo("ENT_REMOTE_BUSY");
        }
    }

    private static final class Connection {
        final RelayListener hostInbox = new RelayListener(false);
        final RelayListener controllerInbox = new RelayListener(false);
        WebSocket host;
        WebSocket controller;

        void open(HttpClient client, URI uri, String device, String source, String id) throws Exception {
            host = hostInbox.open(client, uri, "host", device);
            controller = controllerInbox.open(client, uri, "controller", source);
            hostInbox.expectControl(controller, "connect.request", request(device, source, id));
            controllerInbox.expectControl(host, "connect.accept", link().replace(LINK_ID, id) + handshake(48));
            hostInbox.expectControl(controller, "connection.lease.acquire", lease().replace(LINK_ID, id));
            controllerInbox.expectType("connection.lease.acquire");
        }

        void close() {
            if (controller != null) controller.abort();
            if (host != null) host.abort();
        }
    }
}
