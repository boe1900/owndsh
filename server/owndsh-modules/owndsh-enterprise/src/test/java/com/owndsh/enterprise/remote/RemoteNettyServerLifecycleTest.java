package com.owndsh.enterprise.remote;

import io.netty.handler.ssl.util.SelfSignedCertificate;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.json.JsonMapper;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.time.Clock;
import java.net.ServerSocket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import static com.owndsh.enterprise.remote.RemoteGatewayFixture.*;
import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.nullable;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

@Tag("dev")
class RemoteNettyServerLifecycleTest {
    private static final String HASH = RemoteProtocol.PROTOCOL_SHA256;

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void acceptsRealWebSocketUpgradeAndReturnsHelloAck(boolean browser) throws Exception {
        RemoteNettyProperties properties = new RemoteNettyProperties();
        properties.setEnabled(true);
        properties.setBindAddress("127.0.0.1");
        properties.setPort(freePort());
        String origin = "http://127.0.0.1:" + properties.getPort();

        RemotePeerAuthenticator authenticator = token -> {
            assertTrue(Thread.currentThread().getName().startsWith("owndsh-remote-application-"));
            return "host-token".equals(token)
                ? Optional.of(new RemotePeerIdentity("tenant-a", 42L, browser ? "console" : "harness", "9001"))
                : Optional.empty();
        };
        var presence = new LinkedBlockingQueue<String>();
        var authorizer = authenticatedPeers();
        when(authorizer.onPresence(anyString(), nullable(String.class), anyString(), anyBoolean(), anyString(), anyLong())).thenAnswer(call -> {
            assertTrue(Thread.currentThread().getName().startsWith("owndsh-remote-application-"));
            presence.add(call.getArgument(2));
            return true;
        });
        RemoteNettyServerLifecycle lifecycle = new RemoteNettyServerLifecycle(
            properties,
            JsonMapper.builder().build(),
            authenticator,
            new RemoteGateway(JsonMapper.builder().build(), authorizer),
            Set.of(origin), "enterprise-admin"
        );
        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
        CompletableFuture<String> response = new CompletableFuture<>();
        WebSocket socket = null;
        try {
            lifecycle.start();
            WebSocket.Builder upgrade = client.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(2));
            if (browser) {
                upgrade.header("Cookie", "enterprise-admin=host-token").header("Origin", origin);
            } else {
                upgrade.header("Authorization", "Bearer host-token");
            }
            socket = upgrade.buildAsync(
                    URI.create("ws://127.0.0.1:" + properties.getPort() + RemoteProtocol.WEBSOCKET_PATH),
                    new HelloListener(response)
                )
                .get(5, TimeUnit.SECONDS);
            socket.sendText(helloFrame(), true).get(5, TimeUnit.SECONDS);
            String ack = response.get(5, TimeUnit.SECONDS);
            assertTrue(ack.contains("\"type\":\"hello.ack\""));
            assertTrue(ack.contains(RemoteProtocol.PROTOCOL_SHA256));
            if (!browser) {
                socket.sendText(presenceFrame("REFRESHING"), true).get(5, TimeUnit.SECONDS);
                socket.sendText(presenceFrame("READY"), true).get(5, TimeUnit.SECONDS);
                assertEquals("REFRESHING", presence.poll(5, TimeUnit.SECONDS));
                assertEquals("READY", presence.poll(5, TimeUnit.SECONDS));
            }
        } finally {
            if (socket != null) socket.sendClose(WebSocket.NORMAL_CLOSURE, "test").orTimeout(2, TimeUnit.SECONDS).exceptionally(ignored -> null).join();
            lifecycle.stop();
            client.close();
        }
    }

    @ParameterizedTest
    @CsvSource({"true,true", "false,false", "false,true"})
    void relaysFragmentedMessagesAndDistinguishesHostCloseFromNetworkLoss(boolean graceful, boolean relayOnly) throws Exception {
        var properties = new RemoteNettyProperties();
        properties.setEnabled(true);
        properties.setBindAddress("127.0.0.1");
        properties.setPort(freePort());
        var authorizer = new FakeAuthorizer(Clock.systemUTC());
        authorizer.relayOnly = relayOnly;
        var gateway = new RemoteGateway(JSON, authorizer);
        var server = new RemoteNettyServerLifecycle(properties, JSON,
            token -> Optional.of(new RemotePeerIdentity("tenant", 1, "harness", token)),
            gateway, Set.of(), "enterprise-admin");
        server.start();
        try (var client = HttpClient.newHttpClient()) {
            var uri = URI.create("ws://127.0.0.1:" + properties.getPort() + RemoteProtocol.WEBSOCKET_PATH);
            var host = new RelayListener(relayOnly);
            var controller = new RelayListener(relayOnly);
            WebSocket hostSocket = host.open(client, uri, "host", HOST_ID);
            WebSocket controlSocket = controller.open(client, uri, "controller", CONTROLLER_ID);
            try {
                host.expectControl(controlSocket, "connect.request", request(HOST_ID, CONTROLLER_ID, LINK_ID));
                controller.expectControl(hostSocket, "connect.accept", link() + handshake(48));
                host.expectControl(controlSocket, "connection.lease.acquire", lease());
                controller.expectType("connection.lease.acquire");

                byte[] outgoing = relayBytes(LINK_ID, 0, 65_536);
                controlSocket.sendBinary(ByteBuffer.wrap(outgoing, 0, 3), false).get(5, TimeUnit.SECONDS);
                controlSocket.sendBinary(ByteBuffer.wrap(outgoing, 3, outgoing.length - 3), true).get(5, TimeUnit.SECONDS);
                assertArrayEquals(outgoing, host.binary.poll(5, TimeUnit.SECONDS));
                byte[] reply = relayBytes(LINK_ID, 0, 17);
                hostSocket.sendBinary(ByteBuffer.wrap(reply), true).get(5, TimeUnit.SECONDS);
                assertArrayEquals(reply, controller.binary.poll(5, TimeUnit.SECONDS));
                if (graceful) hostSocket.sendClose(WebSocket.NORMAL_CLOSURE, "done").get(5, TimeUnit.SECONDS);
                else hostSocket.abort();
                var close = JSON.readTree(controller.text.poll(5, TimeUnit.SECONDS));
                assertEquals("close", close.path("kind").asText());
                assertEquals(graceful ? "ENT_REMOTE_CLOSED" : "ENT_REMOTE_NETWORK", close.path("code").asText());
            } finally {
                hostSocket.abort();
                controlSocket.abort();
            }
        } finally {
            server.stop();
        }
    }

    static final class RelayListener implements WebSocket.Listener {
        final LinkedBlockingQueue<String> text = new LinkedBlockingQueue<>();
        final LinkedBlockingQueue<byte[]> binary = new LinkedBlockingQueue<>();
        private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        private final StringBuilder message = new StringBuilder();

        private final boolean relayOnly;

        RelayListener(boolean relayOnly) { this.relayOnly = relayOnly; }

        WebSocket open(HttpClient client, URI uri, String role, String id) throws Exception {
            return open(client, uri, role, id, KEY);
        }

        WebSocket open(HttpClient client, URI uri, String role, String id, String key) throws Exception {
            WebSocket socket = client.newWebSocketBuilder().header("Authorization", "Bearer " + role)
                .buildAsync(uri, this).get(5, TimeUnit.SECONDS);
            expectControl(socket, "hello", hello(role, id).replace(KEY, key));
            return socket;
        }

        void expectControl(WebSocket sender, String type, String fields) throws Exception {
            sender.sendText(control(type, fields), true).get(5, TimeUnit.SECONDS);
            expectType("hello".equals(type) ? "hello.ack" : type);
        }

        void expectType(String type) throws InterruptedException {
            String frame = text.poll(5, TimeUnit.SECONDS);
            assertTrue(frame != null, "missing " + type);
            var response = JSON.readTree(frame);
            assertEquals(type, response.path("type").asText());
            if ("hello.ack".equals(type)) {
                assertTrue(response.at("/payload/relayOnly").isBoolean());
                assertEquals(relayOnly, response.at("/payload/relayOnly").asBoolean());
                assertEquals(HASH, response.at("/payload/protocolSha256").asText());
            }
        }

        @Override
        public CompletionStage<?> onText(WebSocket socket, CharSequence data, boolean last) {
            message.append(data);
            if (last) {
                text.add(message.toString());
                message.setLength(0);
            }
            socket.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onBinary(WebSocket socket, ByteBuffer data, boolean last) {
            byte[] part = new byte[data.remaining()];
            data.get(part);
            bytes.writeBytes(part);
            if (last) {
                binary.add(bytes.toByteArray());
                bytes.reset();
            }
            socket.request(1);
            return null;
        }
    }

    @Test
    void acceptsRealSecureWebSocketUpgradeAndReturnsHelloAck() throws Exception {
        SelfSignedCertificate certificate = new SelfSignedCertificate("localhost");
        RemoteNettyProperties properties = new RemoteNettyProperties();
        properties.setEnabled(true);
        properties.setBindAddress("127.0.0.1");
        properties.setPort(freePort());
        properties.setTlsEnabled(true);
        properties.setCertificate(certificate.certificate().toPath());
        properties.setPrivateKey(certificate.privateKey().toPath());
        properties.setAllowedOrigin("https://localhost:3000");

        RemotePeerAuthenticator authenticator = token -> "host-token".equals(token)
            ? Optional.of(new RemotePeerIdentity("tenant-a", 42L, "PLUGIN", "9001"))
            : Optional.empty();
        RemoteNettyServerLifecycle lifecycle = new RemoteNettyServerLifecycle(
            properties,
            JsonMapper.builder().build(),
            authenticator,
            new RemoteGateway(JsonMapper.builder().build(), authenticatedPeers()),
            Set.of(), "enterprise-admin"
        );
        HttpClient client = insecureTestClient();
        CompletableFuture<String> response = new CompletableFuture<>();
        WebSocket socket = null;
        try {
            lifecycle.start();
            socket = client.newWebSocketBuilder()
                .connectTimeout(Duration.ofSeconds(2))
                .header("Authorization", "Bearer host-token")
                .header("Origin", "https://localhost:3000")
                .buildAsync(
                    URI.create("wss://localhost:" + properties.getPort() + RemoteProtocol.WEBSOCKET_PATH),
                    new HelloListener(response)
                )
                .get(5, TimeUnit.SECONDS);
            socket.sendText(helloFrame(), true).get(5, TimeUnit.SECONDS);
            String ack = response.get(5, TimeUnit.SECONDS);
            assertTrue(ack.contains("\"type\":\"hello.ack\""));
            assertTrue(ack.contains(RemoteProtocol.PROTOCOL_SHA256));
        } finally {
            if (socket != null) socket.sendClose(WebSocket.NORMAL_CLOSURE, "test").orTimeout(2, TimeUnit.SECONDS).exceptionally(ignored -> null).join();
            lifecycle.stop();
            client.close();
            certificate.delete();
        }
    }

    @ParameterizedTest(name = "independent JVM {0}")
    @ValueSource(booleans = {false, true})
    void acceptsIndependentJvmWebSocketUpgrade(boolean tls) throws Exception {
        SelfSignedCertificate certificate = tls ? new SelfSignedCertificate("localhost") : null;
        RemoteNettyProperties properties = new RemoteNettyProperties();
        properties.setEnabled(true);
        properties.setBindAddress("127.0.0.1");
        properties.setPort(freePort());
        properties.setTlsEnabled(tls);
        properties.setAllowedOrigin(tls ? "https://localhost:3000" : "http://127.0.0.1:3000");
        if (certificate != null) {
            properties.setCertificate(certificate.certificate().toPath());
            properties.setPrivateKey(certificate.privateKey().toPath());
        }
        RemotePeerAuthenticator authenticator = token -> "host-token".equals(token)
            ? Optional.of(new RemotePeerIdentity("tenant-a", 42L, "PLUGIN", "9001"))
            : Optional.empty();
        RemoteNettyServerLifecycle lifecycle = new RemoteNettyServerLifecycle(
            properties,
            JsonMapper.builder().build(),
            authenticator,
            new RemoteGateway(JsonMapper.builder().build(), authenticatedPeers()),
            Set.of(), "enterprise-admin"
        );
        Process probe = null;
        try {
            lifecycle.start();
            String scheme = tls ? "wss" : "ws";
            String host = tls ? "localhost" : "127.0.0.1";
            String origin = tls ? "https://localhost:3000" : "http://127.0.0.1:3000";
            String java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
            probe = new ProcessBuilder(
                java,
                "-cp",
                System.getProperty("java.class.path"),
                RemoteWebSocketProbeMain.class.getName(),
                scheme,
                host,
                Integer.toString(properties.getPort()),
                "host-token",
                origin,
                HASH,
                Boolean.toString(tls)
            ).redirectErrorStream(true).start();
            String output = new String(probe.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            assertTrue(probe.waitFor(5, TimeUnit.SECONDS), output);
            assertTrue(probe.exitValue() == 0, output);
            assertTrue(output.contains("\"type\":\"hello.ack\""), output);
            assertTrue(output.contains(RemoteProtocol.PROTOCOL_SHA256), output);
        } finally {
            if (probe != null && probe.isAlive()) probe.destroyForcibly();
            lifecycle.stop();
            if (certificate != null) certificate.delete();
        }
    }

    private static RemoteGatewayAuthorizer authenticatedPeers() {
        RemoteGatewayAuthorizer authorizer = mock(RemoteGatewayAuthorizer.class);
        when(authorizer.authorizePeer(any(), anyString(), anyString(), nullable(String.class))).thenReturn(true);
        when(authorizer.isPeerActive(any(), anyString(), anyString(), nullable(String.class))).thenReturn(true);
        return authorizer;
    }

    static int freePort() throws IOException {
        try (ServerSocket socket = new ServerSocket(0)) {
            return socket.getLocalPort();
        }
    }

    private static HttpClient insecureTestClient() throws Exception {
        // shortcut: trust only the ephemeral test certificate; production clients use deployment trust roots.
        TrustManager[] trustManagers = { new X509TrustManager() {
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            @Override public void checkClientTrusted(X509Certificate[] chain, String authType) { }
            @Override public void checkServerTrusted(X509Certificate[] chain, String authType) { }
        } };
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, trustManagers, new SecureRandom());
        SSLParameters parameters = new SSLParameters();
        parameters.setEndpointIdentificationAlgorithm("");
        return HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).sslContext(context).sslParameters(parameters).build();
    }

    private static String helloFrame() {
        return "{\"v\":1,\"type\":\"hello\",\"id\":\"rf_01J8K8M4QJ9K4Y5W8R1T2P3N4M\",\"ts\":1794045600000,\"payload\":{"
            + "\"role\":\"host\",\"deviceId\":\"9001\",\"capabilities\":[\"remote.connect\",\"host.describe\"],"
            + "\"protocolSha256\":\"" + HASH + "\"}}";
    }

    private static String presenceFrame(String state) {
        return RemoteGatewayFixture.control("presence.update",
            "\"state\":\"" + state + "\",\"remoteEnabled\":true,\"capabilities\":[\"remote.connect\"]");
    }

    private static final class HelloListener implements WebSocket.Listener {
        private final CompletableFuture<String> response;
        private final StringBuilder text = new StringBuilder();

        private HelloListener(CompletableFuture<String> response) {
            this.response = response;
        }

        @Override
        public void onOpen(WebSocket webSocket) {
            webSocket.request(1);
        }

        @Override
        public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            text.append(data);
            if (last) response.complete(text.toString());
            webSocket.request(1);
            return CompletableFuture.completedFuture(null);
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            response.completeExceptionally(error);
        }
    }
}
