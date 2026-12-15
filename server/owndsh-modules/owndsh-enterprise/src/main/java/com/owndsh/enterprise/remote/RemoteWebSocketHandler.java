package com.owndsh.enterprise.remote;

import io.netty.channel.Channel;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.DefaultChannelPromise;
import io.netty.util.AttributeKey;
import io.netty.channel.SimpleChannelInboundHandler;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.PingWebSocketFrame;
import io.netty.handler.codec.http.websocketx.PongWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketServerProtocolHandler;
import io.netty.handler.timeout.IdleState;
import io.netty.handler.timeout.IdleStateEvent;
import io.netty.util.concurrent.EventExecutor;
import io.netty.util.concurrent.ImmediateEventExecutor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

public final class RemoteWebSocketHandler extends SimpleChannelInboundHandler<WebSocketFrame> {
    public static final AttributeKey<String> PEER_ID = AttributeKey.valueOf("owndsh.remote.peerId");
    private static final AttributeKey<Boolean> CLOSING = AttributeKey.valueOf(RemoteWebSocketHandler.class, "closing");
    private final JsonMapper json;
    private final int maxFrameBytes;
    private final RemoteGateway gateway;
    private final EventExecutor timers;

    public RemoteWebSocketHandler(JsonMapper json, int maxFrameBytes, RemoteGateway gateway) {
        this(json, maxFrameBytes, gateway, null);
    }

    RemoteWebSocketHandler(JsonMapper json, int maxFrameBytes, RemoteGateway gateway, EventExecutor timers) {
        this.timers = timers;
        this.json = json;
        this.maxFrameBytes = maxFrameBytes;
        this.gateway = Objects.requireNonNull(gateway, "gateway");
    }

    @Override
    public void channelActive(ChannelHandlerContext context) {
        context.fireChannelActive();
        if (!context.channel().config().isAutoRead()) context.read();
    }

    @Override
    public void channelReadComplete(ChannelHandlerContext context) {
        context.fireChannelReadComplete();
        if (context.channel().isActive() && !closing(context.channel()) && !context.channel().config().isAutoRead()) context.read();
    }

    @Override
    protected void channelRead0(ChannelHandlerContext context, WebSocketFrame frame) {
        if (closing(context.channel())) return;
        if (frame instanceof PingWebSocketFrame ping) {
            context.writeAndFlush(new PongWebSocketFrame(ping.content().retain()));
            return;
        }
        if (frame instanceof PongWebSocketFrame) return;
        if (!frame.isFinalFragment() || frame.rsv() != 0) {
            reject(context, "invalid websocket message");
            return;
        }
        if (frame.content().readableBytes() > maxFrameBytes) {
            close(context.channel(), RemoteProtocol.CLOSE_FRAME_TOO_LARGE, "frame too large");
            return;
        }
        if (frame instanceof BinaryWebSocketFrame binary) {
            relayData(context, binary);
            return;
        }
        if (RemoteRelayChannels.data(context.channel()) || !(frame instanceof TextWebSocketFrame textFrame)) {
            reject(context, "unsupported websocket frame");
            return;
        }
        final JsonNode root;
        try {
            root = json.readTree(textFrame.text());
        } catch (RuntimeException exception) {
            reject(context, "invalid json");
            return;
        }
        if (root.has("kind")) {
            if (!validRelayClose(root)) {
                reject(context, "invalid relay frame");
                return;
            }
            gateway.relayClose(context.channel(), root.path("linkId").asText(), root.path("code").asText());
            return;
        }
        if (!validBase(root) || !RemoteProtocol.CONTROL_TYPES.contains(root.path("type").asText())) {
            reject(context, "invalid remote frame");
            return;
        }
        if ("relay.attach".equals(root.path("type").asText())) {
            gateway.attachRelay(context, root.path("payload"));
            return;
        }
        if ("hello".equals(root.path("type").asText())) {
            if (!validHello(root.path("payload"))) {
                reject(context, "invalid hello");
                return;
            }
            gateway.hello(context.channel(), root, timers == null ? context.executor() : timers);
            return;
        }
        gateway.control(context, root);
    }

    @Override
    public void exceptionCaught(ChannelHandlerContext context, Throwable cause) {
        if (cause instanceof RuntimeException) {
            close(context.channel(), RemoteProtocol.CLOSE_AUTH_UNAVAILABLE, "control service unavailable");
            return;
        }
        if (!(cause instanceof java.io.IOException)) markClosing(context.channel());
        context.close();
    }

    @Override
    public void channelInactive(ChannelHandlerContext context) {
        try {
            gateway.channelClosed(context.channel());
        } finally {
            context.channel().attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(null);
        }
    }

    @Override
    public void userEventTriggered(ChannelHandlerContext context, Object event) {
        if (event instanceof WebSocketServerProtocolHandler.HandshakeComplete
            && context.pipeline().context(RemoteUpgradeAuthHandler.class) != null) {
            // Login and ongoing session checks live on the channel attributes.
            // Encrypted frames no longer cross the HTTP worker queue.
            context.pipeline().remove(RemoteUpgradeAuthHandler.class);
        }
        if (event instanceof IdleStateEvent idle) {
            if (closing(context.channel())) return;
            if (idle.state() == IdleState.WRITER_IDLE) {
                context.writeAndFlush(new PingWebSocketFrame());
                return;
            }
            if (idle.state() == IdleState.READER_IDLE) {
                close(context.channel(), RemoteProtocol.CLOSE_LEASE_EXPIRED, "remote heartbeat expired");
                return;
            }
        }
        context.fireUserEventTriggered(event);
    }

    static boolean validBase(JsonNode root) {
        if (root == null || !root.isObject() || root.path("v").asInt(-1) != RemoteProtocol.VERSION
            || !root.path("id").isTextual() || !root.path("type").isTextual()
            || !root.path("payload").isObject()) return false;
        if (!root.path("id").asText().matches("^rf_[0-9A-HJKMNP-TV-Z]{26}$")) return false;
        return root.path("ts").isIntegralNumber() && root.path("ts").asLong(-1) >= 0
            && fieldsExactly(root, Set.of("v", "type", "id", "ts", "payload"));
    }

    private static boolean validHello(JsonNode payload) {
        String role = payload.path("role").asText();
        String peerId = payload.path("deviceId").asText();
        String hash = payload.path("protocolSha256").asText();
        JsonNode capabilities = payload.path("capabilities");
        return ("host".equals(role) || "controller".equals(role))
            && RemoteProtocol.PEER_ID.matcher(peerId).matches()
            && capabilities.isArray() && capabilities.size() <= 8
            && RemoteProtocol.PROTOCOL_SHA256.equals(hash)
            && uniqueCapabilities(capabilities)
            && (!payload.has("publicKey") || (payload.path("publicKey").isTextual()
                && payload.path("publicKey").asText().length() <= 256))
            && fieldsExactly(payload, Set.of("role", "deviceId", "capabilities", "protocolSha256", "publicKey"));
    }

    private void relayData(ChannelHandlerContext context, BinaryWebSocketFrame frame) {
        var bytes = frame.content();
        int payloadBytes = bytes.readableBytes() - RemoteProtocol.RELAY_HEADER_BYTES;
        if (payloadBytes > RemoteProtocol.MAX_RELAY_PAYLOAD_BYTES) {
            close(context.channel(), RemoteProtocol.CLOSE_FRAME_TOO_LARGE, "relay payload too large");
            return;
        }
        var header = relayHeader(bytes);
        if (header == null) {
            reject(context, "invalid relay header");
            return;
        }
        if (RemoteRelayChannels.data(context.channel())) gateway.relays.receive(context.channel(), frame);
        else gateway.relay(context.channel(), header.linkId(), header.sequence(), frame);
    }

    record RelayHeader(String linkId, long sequence) {}

    static RelayHeader relayHeader(io.netty.buffer.ByteBuf bytes) {
        int start = bytes.readerIndex();
        int payload = bytes.readableBytes() - RemoteProtocol.RELAY_HEADER_BYTES;
        if (payload < RemoteProtocol.MIN_RELAY_PAYLOAD_BYTES || payload > RemoteProtocol.MAX_RELAY_PAYLOAD_BYTES
            || bytes.getUnsignedShort(start) != 0x4f02) return null;
        String linkId = bytes.toString(start + 2, 30, StandardCharsets.US_ASCII);
        long sequence = bytes.getLong(start + 32);
        if (!RemoteProtocol.LINK_ID.matcher(linkId).matches() || sequence < 0 || sequence > RemoteProtocol.MAX_RELAY_SEQUENCE) return null;
        return new RelayHeader(linkId, sequence);
    }

    static boolean validRelayClose(JsonNode root) {
        JsonNode sequence = root.path("seq");
        String code = root.path("code").asText("").strip();
        return root.isObject() && root.path("v").isIntegralNumber() && root.path("v").canConvertToInt()
            && root.path("v").asInt() == RemoteProtocol.VERSION && "close".equals(root.path("kind").asText())
            && root.path("linkId").isTextual() && RemoteProtocol.LINK_ID.matcher(root.path("linkId").asText()).matches()
            && sequence.isIntegralNumber() && sequence.canConvertToLong() && sequence.asLong() >= 0
            && sequence.asLong() <= RemoteProtocol.MAX_RELAY_SEQUENCE
            && root.path("code").isTextual() && !code.isEmpty() && code.length() <= 64
            && fieldsExactly(root, Set.of("v", "kind", "linkId", "seq", "code"));
    }

    private static boolean uniqueCapabilities(JsonNode values) {
        Set<String> seen = new HashSet<>();
        for (JsonNode value : values) {
            if (!value.isTextual() || !RemoteProtocol.CAPABILITIES.contains(value.asText()) || !seen.add(value.asText())) return false;
        }
        return true;
    }

    private static boolean fieldsExactly(JsonNode object, Set<String> allowed) {
        for (String field : object.propertyNames()) if (!allowed.contains(field)) return false;
        return true;
    }

    private static void reject(ChannelHandlerContext context, String reason) {
        close(context.channel(), RemoteProtocol.CLOSE_PROTOCOL_ERROR, reason);
    }

    static void markClosing(Channel channel) {
        channel.attr(CLOSING).set(true);
    }

    static boolean closing(Channel channel) {
        return Boolean.TRUE.equals(channel.attr(CLOSING).get());
    }

    static void close(Channel channel, int code, String reason) {
        if (!channel.attr(CLOSING).compareAndSet(null, true)) return;
        if (!channel.isActive()) {
            channel.close();
            return;
        }
        final ScheduledFuture<?> deadline;
        try {
            // 截止时间直接关闭 socket，避免排队等待仍在执行的业务 handler。
            deadline = channel.eventLoop().schedule(() -> channel.unsafe().close(channel.newPromise()), 1, TimeUnit.SECONDS);
        } catch (RejectedExecutionException exception) {
            channel.close();
            return;
        }
        channel.closeFuture().addListener(future -> deadline.cancel(false));
        var promise = new DefaultChannelPromise(channel, ImmediateEventExecutor.INSTANCE);
        promise.addListener(ChannelFutureListener.CLOSE);
        try {
            channel.writeAndFlush(new CloseWebSocketFrame(code, reason), promise);
        } catch (RuntimeException exception) {
            promise.tryFailure(exception);
        }
    }
}
