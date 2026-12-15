package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.domain.RemoteControlException;
import io.grpc.CallOptions;
import io.grpc.ManagedChannel;
import io.grpc.ConnectivityState;
import io.grpc.MethodDescriptor;
import io.grpc.Server;
import io.grpc.ServerServiceDefinition;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import io.grpc.netty.shaded.io.grpc.netty.GrpcSslContexts;
import io.grpc.netty.shaded.io.grpc.netty.NettyChannelBuilder;
import io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder;
import io.grpc.netty.shaded.io.netty.handler.ssl.ClientAuth;
import io.grpc.netty.shaded.io.netty.handler.ssl.SslContext;
import io.grpc.stub.ClientCalls;
import io.grpc.stub.ServerCalls;
import io.grpc.stub.StreamObserver;
import org.redisson.api.RedissonClient;
import org.springframework.context.SmartLifecycle;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/** Only the owner of the host socket runs the pairing, lease and sequence state machine. */
final class RemoteMesh implements SmartLifecycle {
    private static final String SERVICE = "owndsh.remote.v1.Peering";
    private static final int MAX_MESSAGE = RemoteProtocol.MAX_FRAME_BYTES + 8192;
    private static final MethodDescriptor<byte[], byte[]> BRIDGE = method("Bridge", MethodDescriptor.MethodType.BIDI_STREAMING);
    private static final MethodDescriptor<byte[], byte[]> RELAY = method("Relay", MethodDescriptor.MethodType.BIDI_STREAMING);
    private static final MethodDescriptor<byte[], byte[]> COMMAND = method("Command", MethodDescriptor.MethodType.UNARY);
    record Open(String protocol, UUID generation, String controller, String publicKey, RemotePeerIdentity identity, boolean resume, JsonNode request) {}
    enum Action { CURRENT, DISCONNECT, REVOKE }
    record Command(Action action, String device, UUID generation, String link) {}
    record Result(String link, String error) {}

    final RemoteOwners owners;
    private final RemoteClusterProperties settings;
    private final RemoteGateway gateway;
    private final JsonMapper json;
    private final Map<InetSocketAddress, ManagedChannel> channels = new HashMap<>();
    private volatile Server server;
    private SslContext clientTls;

    RemoteMesh(RemoteClusterProperties settings, RedissonClient redis, RemoteGateway gateway, JsonMapper json) {
        this.settings = settings;
        this.gateway = gateway;
        this.json = json;
        owners = new RemoteOwners(redis, json, settings);
    }

    @Override public synchronized void start() {
        if (server != null) return;
        settings.validate();
        try {
            var cert = settings.certificate().toFile();
            var key = settings.privateKey().toFile();
            var ca = settings.ca().toFile();
            clientTls = GrpcSslContexts.forClient().keyManager(cert, key).trustManager(ca).build();
            var serverTls = GrpcSslContexts.forServer(cert, key).trustManager(ca).clientAuth(ClientAuth.REQUIRE).build();
            var service = ServerServiceDefinition.builder(SERVICE)
                .addMethod(BRIDGE, ServerCalls.asyncBidiStreamingCall(this::accept))
                .addMethod(RELAY, ServerCalls.asyncBidiStreamingCall(this::acceptRelay))
                .addMethod(COMMAND, ServerCalls.asyncUnaryCall(this::command))
                .build();
            server = NettyServerBuilder.forAddress(new InetSocketAddress(settings.address(), settings.port()))
                .maxInboundMessageSize(MAX_MESSAGE).sslContext(serverTls)
                .permitKeepAliveTime(15, TimeUnit.SECONDS).addService(service).build().start();
            gateway.cluster(this);
        } catch (IOException failure) {
            throw new IllegalStateException("Remote peering listener failed", failure);
        }
    }

    private synchronized ManagedChannel channel(RemoteOwners.Route route) {
        if (server == null) throw new RemoteControlException("ENT_REMOTE_UNAVAILABLE");
        var target = new InetSocketAddress(route.address(), route.port());
        if (!channels.containsKey(target)) {
            // Pod IPs change during rollouts. Retire idle channels before adding a new destination.
            channels.values().removeIf(existing -> {
                if (existing.getState(false) != ConnectivityState.IDLE) return false;
                existing.shutdown();
                return true;
            });
        }
        return channels.computeIfAbsent(target, address -> NettyChannelBuilder.forAddress(address)
            .overrideAuthority(RemoteClusterProperties.SERVICE_NAME).sslContext(clientTls)
            .maxInboundMessageSize(MAX_MESSAGE).disableRetry().keepAliveTime(20, TimeUnit.SECONDS)
            .keepAliveTimeout(5, TimeUnit.SECONDS).idleTimeout(2, TimeUnit.MINUTES).build());
    }

    void connect(RemoteOwners.Route route, RemotePipe pipe, Open open) {
        connect(route, pipe, BRIDGE, open);
    }

    void connectRelay(RemoteOwners.Route route, RemotePipe pipe, RemoteRelayChannels.Open open) {
        connect(route, pipe, RELAY, open);
    }

    private StreamObserver<byte[]> acceptRelay(StreamObserver<byte[]> response) {
        var pipe = new RemotePipe(gateway.relays.inbound());
        pipe.accept(response);
        return pipe;
    }

    private void connect(RemoteOwners.Route route, RemotePipe pipe, MethodDescriptor<byte[], byte[]> method, Object open) {
        var call = channel(route).newCall(method, CallOptions.DEFAULT);
        ClientCalls.asyncBidiStreamingCall(call, pipe);
        if (!pipe.send(json.writeValueAsBytes(open))) throw new RemoteControlException("ENT_REMOTE_UNAVAILABLE");
    }

    private StreamObserver<byte[]> accept(StreamObserver<byte[]> response) {
        var pipe = new RemotePipe(gateway.inbound());
        pipe.accept(response);
        return pipe;
    }

    String request(RemoteOwners.Route route, Action action, String device, String link) {
        Command command = new Command(action, device, route.generation(), link);
        if (owners.local(route)) return gateway.localCommand(command);
        try {
            var bytes = ClientCalls.blockingUnaryCall(channel(route), COMMAND, CallOptions.DEFAULT.withDeadlineAfter(4, TimeUnit.SECONDS),
                json.writeValueAsBytes(command));
            Result result = json.readValue(bytes, Result.class);
            if (result.error() != null) throw new RemoteControlException(result.error());
            return result.link();
        } catch (StatusRuntimeException unavailable) {
            throw new RemoteControlException("ENT_REMOTE_UNAVAILABLE");
        }
    }

    private void command(byte[] request, StreamObserver<byte[]> response) {
        try {
            Command command = json.readValue(request, Command.class);
            String link = gateway.localCommand(command);
            response.onNext(json.writeValueAsBytes(new Result(link, null)));
        } catch (RemoteControlException rejected) {
            response.onNext(json.writeValueAsBytes(new Result(null, rejected.code())));
        } catch (RuntimeException unavailable) {
            response.onError(Status.UNAVAILABLE.asRuntimeException());
            return;
        }
        response.onCompleted();
    }

    // JSON is confined to setup/control. A data message carries the exact existing
    // binary relay frame, without base64, protobuf wrapping or a second nonce.
    private static MethodDescriptor<byte[], byte[]> method(String name, MethodDescriptor.MethodType type) {
        var raw = new MethodDescriptor.Marshaller<byte[]>() {
            @Override public InputStream stream(byte[] value) { return new ByteArrayInputStream(value); }
            @Override public byte[] parse(InputStream input) {
                try {
                    byte[] data = input.readNBytes(MAX_MESSAGE + 1);
                    if (data.length == 0 || data.length > MAX_MESSAGE) throw Status.INVALID_ARGUMENT.asRuntimeException();
                    return data;
                } catch (IOException failure) { throw Status.DATA_LOSS.asRuntimeException(); }
            }
        };
        return MethodDescriptor.<byte[], byte[]>newBuilder().setType(type)
            .setFullMethodName(MethodDescriptor.generateFullMethodName(SERVICE, name))
            .setRequestMarshaller(raw).setResponseMarshaller(raw).build();
    }

    @Override public synchronized void stop() {
        if (server == null) return;
        server.shutdownNow();
        server = null;
        channels.values().forEach(ManagedChannel::shutdownNow);
        channels.clear();
    }
    @Override public boolean isRunning() { return server != null; }
    @Override public int getPhase() { return Integer.MAX_VALUE - 101; }
}
