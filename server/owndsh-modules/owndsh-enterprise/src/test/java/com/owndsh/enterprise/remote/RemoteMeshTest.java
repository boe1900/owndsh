package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.RemoteNettyServerLifecycleTest.RelayListener;
import com.owndsh.enterprise.remote.domain.RemoteControlException;
import com.owndsh.enterprise.test.RedisTestServer;
import io.netty.handler.ssl.util.SelfSignedCertificate;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.redisson.api.RedissonClient;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Clock;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

import static com.owndsh.enterprise.remote.RemoteGatewayFixture.*;
import static com.owndsh.enterprise.remote.RemoteNettyServerLifecycleTest.freePort;
import static org.assertj.core.api.Assertions.*;

@Tag("dev")
class RemoteMeshTest {
    private static final RedissonClient REDIS = RedisTestServer.client();

    @AfterAll static void shutdown() { REDIS.shutdown(); }

    @Test
    void reconnectedHostFencesOldOwnerEvenWhenItsPodAddressIsReused() {
        var first = new RemoteOwners(REDIS, JSON, new RemoteClusterProperties(true, "127.0.0.1", 8091, null, null, null));
        var second = new RemoteOwners(REDIS, JSON, new RemoteClusterProperties(true, "127.0.0.1", 8091, null, null, null));
        var stale = first.claim(HOST_ID);
        var live = second.claim(HOST_ID);
        assertThat(first.publish(HOST_ID, stale, () -> { throw new AssertionError(); })).isFalse();
        first.release(HOST_ID, stale, () -> { throw new AssertionError(); });
        assertThat(second.find(HOST_ID)).isEqualTo(live).isNotEqualTo(stale);
        second.release(HOST_ID, live, () -> {});
        assertThat(first.find(HOST_ID)).isNull();
    }

    @Test
    void routesAcrossIndependentListenersAndRejectsStaleCommands() throws Exception {
        var cert = new SelfSignedCertificate(RemoteClusterProperties.SERVICE_NAME);
        try (var a = new Node(cert); var b = new Node(cert); var client = HttpClient.newHttpClient()) {
            var host = new RelayListener(false);
            var controller = new RelayListener(false);
            var hostSocket = host.open(client, a.uri, "host", HOST_ID);
            var controlSocket = controller.open(client, b.uri, "controller", CONTROLLER_ID);
            try {
                ready(hostSocket, a);
                pair(host, hostSocket, controller, controlSocket);
                assertThat(b.gateway.currentConnection(HOST_ID)).contains(LINK_ID);
                assertThat(a.gateway.currentConnection(HOST_ID)).contains(LINK_ID);
                assertThatThrownBy(() -> b.gateway.disconnect(HOST_ID, "old"))
                    .isInstanceOf(RemoteControlException.class).hasFieldOrPropertyWithValue("code", "ENT_REMOTE_BUSY");
                host.expectControl(controlSocket, "connection.lease.renew", lease());
                controller.expectType("connection.lease.renew");
                int ingressChecks = b.auth.peerChecks.get();
                int ownerChecks = a.auth.leaseChecks.get();
                for (int i = 0; i < 32; i++) {
                    controlSocket.sendBinary(ByteBuffer.wrap(relayBytes(LINK_ID, i, 65536)), true).join();
                    hostSocket.sendBinary(ByteBuffer.wrap(relayBytes(LINK_ID, i, 32768)), true).join();
                }
                for (int i = 0; i < 32; i++) {
                    assertThat(host.binary.poll(8, TimeUnit.SECONDS)).isEqualTo(relayBytes(LINK_ID, i, 65536));
                    assertThat(controller.binary.poll(8, TimeUnit.SECONDS)).isEqualTo(relayBytes(LINK_ID, i, 32768));
                }
                // Include any periodic checks during this real two-way WebSocket/gRPC exchange.
                assertThat(b.auth.peerChecks.get() - ingressChecks).isBetween(1, 31);
                assertThat(a.auth.leaseChecks.get() - ownerChecks).isBetween(1, 31);
                b.gateway.disconnect(HOST_ID, LINK_ID);
                assertCloseCode(host, "ENT_REMOTE_TAKEN_OVER");
                assertCloseCode(controller, "ENT_REMOTE_TAKEN_OVER");
                assertThat(b.gateway.currentConnection(HOST_ID)).isEmpty();
            } finally {
                hostSocket.abort();
                controlSocket.abort();
            }
        } finally { cert.delete(); }
    }

    @Test
    void independentDataSocketsMayEnterEitherPodAndSurviveControllerLoss() throws Exception {
        var cert = new SelfSignedCertificate(RemoteClusterProperties.SERVICE_NAME);
        try (var a = new Node(cert); var b = new Node(cert); var client = HttpClient.newHttpClient()) {
            var host = new RelayListener(false);
            var controller = new RelayListener(false);
            var hs = host.open(client, a.uri, "host", HOST_ID);
            var cs = controller.open(client, b.uri, "controller", CONTROLLER_ID);
            var hd = new RelayListener(false);
            var cd = new RelayListener(false);
            var dataHost = client.newWebSocketBuilder().header("Authorization", "Bearer host").buildAsync(b.uri, hd).join();
            var dataController = client.newWebSocketBuilder().header("Authorization", "Bearer controller").buildAsync(a.uri, cd).join();
            try {
                ready(hs, a);
                cs.sendText(control("connect.request", RemoteRelayChannelsTest.splitRequest()), true).join();
                String first = JSON.readTree(host.text.poll(8, TimeUnit.SECONDS)).at("/payload/bindingId").asText();
                dataHost.sendText(control("relay.attach", RemoteRelayChannelsTest.attachment("host", first)), true).join();
                hs.sendText(control("connect.accept", link() + handshake(48)), true).join();
                String second = JSON.readTree(controller.text.poll(8, TimeUnit.SECONDS)).at("/payload/bindingId").asText();
                dataController.sendText(control("relay.attach", RemoteRelayChannelsTest.attachment("controller", second)), true).join();
                var ready = JSON.readTree(hd.text.poll(8, TimeUnit.SECONDS));
                assertThat(ready.path("type").asText()).isEqualTo("relay.ready");
                assertThat(ready).isEqualTo(JSON.readTree(cd.text.poll(8, TimeUnit.SECONDS)));
                String active = lease().replace(LEASE_ID, ready.at("/payload/leaseId").asText());
                for (int i = 0; i < 2; i++) {
                    if (i == 1) {
                        cs.abort();
                        assertCloseCode(host, "ENT_REMOTE_NETWORK");
                    }
                    byte[] request = relayBytes(LINK_ID, i, 65536);
                    byte[] reply = relayBytes(LINK_ID, i, 17);
                    dataController.sendBinary(ByteBuffer.wrap(request), true).join();
                    assertThat(hd.binary.poll(5, TimeUnit.SECONDS)).isEqualTo(request);
                    dataHost.sendBinary(ByteBuffer.wrap(reply), true).join();
                    assertThat(cd.binary.poll(5, TimeUnit.SECONDS)).isEqualTo(reply);
                }
                cs = controller.open(client, a.uri, "controller", CONTROLLER_ID);
                host.expectControl(cs, "connection.resume", active + ",\"deviceId\":\"" + HOST_ID
                    + "\",\"controllerId\":\"" + CONTROLLER_ID + "\"");
                hs.sendText(control("connection.resume.accept", active), true).join();
                host.expectType("connection.resumed");
                controller.expectType("connection.resumed");
                byte[] packet = relayBytes(LINK_ID, 2, 4096);
                dataController.sendBinary(ByteBuffer.wrap(packet), true).join();
                assertThat(hd.binary.poll(5, TimeUnit.SECONDS)).isEqualTo(packet);
                b.gateway.disconnect(HOST_ID, LINK_ID);
                assertCloseCode(host, "ENT_REMOTE_TAKEN_OVER");
                assertCloseCode(controller, "ENT_REMOTE_TAKEN_OVER");
            } finally {
                dataController.abort();
                dataHost.abort();
                hs.abort();
                cs.abort();
            }
        } finally { cert.delete(); }
    }

    @Test
    void revocationOnAnotherNodeClosesBothEndpoints() throws Exception {
        var cert = new SelfSignedCertificate(RemoteClusterProperties.SERVICE_NAME);
        try (var a = new Node(cert); var b = new Node(cert); var client = HttpClient.newHttpClient()) {
            var host = new RelayListener(false);
            var controller = new RelayListener(false);
            var hostSocket = host.open(client, a.uri, "host", HOST_ID);
            var controlSocket = controller.open(client, b.uri, "controller", CONTROLLER_ID);
            try {
                ready(hostSocket, a);
                pair(host, hostSocket, controller, controlSocket);
                b.gateway.closeRevokedLink(HOST_ID, LINK_ID);
                assertCloseCode(host, "ENT_REMOTE_LEASE_EXPIRED");
                assertCloseCode(controller, "ENT_REMOTE_LEASE_EXPIRED");
            } finally {
                hostSocket.abort();
                controlSocket.abort();
            }
        } finally { cert.delete(); }
    }

    @Test
    void lostOwnerEndsTheOldStreamAndHostCanRegisterOnTheSurvivor() throws Exception {
        var cert = new SelfSignedCertificate(RemoteClusterProperties.SERVICE_NAME);
        try (var a = new Node(cert); var b = new Node(cert); var client = HttpClient.newHttpClient()) {
            var host = new RelayListener(false);
            var controller = new RelayListener(false);
            var hostSocket = host.open(client, a.uri, "host", HOST_ID);
            var controlSocket = controller.open(client, b.uri, "controller", CONTROLLER_ID);
            try {
                ready(hostSocket, a);
                pair(host, hostSocket, controller, controlSocket);
                var old = b.mesh.owners.find(HOST_ID);
                a.mesh.stop();
                for (int i = 0; i < 150 && !controlSocket.isInputClosed(); i++) Thread.sleep(40);
                assertThat(controlSocket.isInputClosed()).isTrue();
                var nextHost = new RelayListener(false);
                var nextControl = new RelayListener(false);
                var nextHostSocket = nextHost.open(client, b.uri, "host", HOST_ID);
                var nextControlSocket = nextControl.open(client, b.uri, "controller", CONTROLLER_ID);
                try {
                    ready(nextHostSocket, b);
                    a.listener.stop();
                    pair(nextHost, nextHostSocket, nextControl, nextControlSocket);
                    var stale = new RemoteMesh.Command(RemoteMesh.Action.DISCONNECT, HOST_ID, old.generation(), LINK_ID);
                    assertThatThrownBy(() -> b.gateway.localCommand(stale)).isInstanceOf(RemoteControlException.class);
                    assertThat(b.gateway.currentConnection(HOST_ID)).contains(LINK_ID);
                } finally { nextHostSocket.abort(); nextControlSocket.abort(); }
            } finally { hostSocket.abort(); controlSocket.abort(); }
        } finally { cert.delete(); }
    }

    @Test
    void anotherCertificateAuthorityCannotSendManagementCommands() throws Exception {
        var one = new SelfSignedCertificate(RemoteClusterProperties.SERVICE_NAME);
        var two = new SelfSignedCertificate(RemoteClusterProperties.SERVICE_NAME);
        try (var a = new Node(one); var b = new Node(two); var client = HttpClient.newHttpClient()) {
            var host = new RelayListener(false);
            var hostSocket = host.open(client, a.uri, "host", HOST_ID);
            try {
                ready(hostSocket, a);
                assertThatThrownBy(() -> b.gateway.currentConnection(HOST_ID))
                    .isInstanceOf(RemoteControlException.class).hasFieldOrPropertyWithValue("code", "ENT_REMOTE_UNAVAILABLE");
            } finally { hostSocket.abort(); }
        } finally { one.delete(); two.delete(); }
    }

    private static void assertCloseCode(RelayListener peer, String code) throws Exception {
        String frame = peer.text.poll(8, TimeUnit.SECONDS);
        assertThat(frame).isNotNull();
        assertThat(JSON.readTree(frame).path("code").asText()).isEqualTo(code);
    }

    private static void ready(WebSocket socket, Node owner) throws Exception {
        socket.sendText(control("presence.update", "\"state\":\"READY\",\"remoteEnabled\":true,\"capabilities\":[\"remote.connect\"]"), true).join();
        for (int i = 0; i < 100 && owner.auth.presenceTime == 0; i++) Thread.sleep(20);
        assertThat(owner.auth.presenceTime).isPositive();
    }

    private static void pair(RelayListener host, WebSocket hostSocket, RelayListener controller, WebSocket controlSocket) throws Exception {
        host.expectControl(controlSocket, "connect.request", request(HOST_ID, CONTROLLER_ID, LINK_ID));
        controller.expectControl(hostSocket, "connect.accept", link() + handshake(48));
        host.expectControl(controlSocket, "connection.lease.acquire", lease());
        controller.expectType("connection.lease.acquire");
    }

    static final class Node implements AutoCloseable {
        final FakeAuthorizer auth = new FakeAuthorizer(Clock.systemUTC());
        final RemoteGateway gateway;
        final RemoteMesh mesh;
        final RemoteNettyServerLifecycle listener;
        final URI uri;

        Node(SelfSignedCertificate cert) throws Exception {
            this(cert, REDIS, null, token -> Optional.of(new RemotePeerIdentity("tenant", 1, "harness", token)));
        }

        Node(SelfSignedCertificate cert, RedissonClient redis, RemoteGatewayAuthorizer authorizer, RemotePeerAuthenticator login) throws Exception {
            gateway = new RemoteGateway(JSON, authorizer == null ? auth : authorizer);
            var props = new RemoteNettyProperties();
            props.setEnabled(true);
            props.setBindAddress("127.0.0.1");
            props.setPort(freePort());
            uri = URI.create("ws://127.0.0.1:" + props.getPort() + RemoteProtocol.WEBSOCKET_PATH);
            var config = new RemoteClusterProperties(true, "127.0.0.1", freePort(),
                cert.certificate().toPath(), cert.certificate().toPath(), cert.privateKey().toPath());
            mesh = new RemoteMesh(config, redis, gateway, JSON);
            listener = new RemoteNettyServerLifecycle(props, JSON,
                login, gateway, java.util.Set.of(), "enterprise-admin");
            mesh.start();
            listener.start();
        }

        @Override public void close() { listener.stop(); mesh.stop(); }
    }
}
