/**
 * [INPUT]: 依赖 Netty TextWebSocketFrame、Jackson JsonMapper 和 Remote control frame envelope。
 * [OUTPUT]: 校验 WS envelope、固定协议 hash 和帧边界，维护读空闲超时和带截止时间的主动关闭。
 * [POS]: remote 的 carrier handler；不解密密文、不调用 Typert、不落正文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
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
import io.netty.handler.timeout.IdleState;
import io.netty.handler.timeout.IdleStateEvent;
import io.netty.util.concurrent.ImmediateEventExecutor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.util.HashSet;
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

    public RemoteWebSocketHandler(JsonMapper json, int maxFrameBytes) {
        this(json, maxFrameBytes, null);
    }

    public RemoteWebSocketHandler(JsonMapper json, int maxFrameBytes, RemoteGateway gateway) {
        this.json = json;
        this.maxFrameBytes = maxFrameBytes;
        this.gateway = gateway;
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
        if (frame instanceof BinaryWebSocketFrame) {
            reject(context, "binary frames are not supported");
            return;
        }
        if (!(frame instanceof TextWebSocketFrame textFrame)) {
            reject(context, "unsupported websocket frame");
            return;
        }
        String text = textFrame.text();
        if (text.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > maxFrameBytes) {
            close(context.channel(), RemoteProtocol.CLOSE_FRAME_TOO_LARGE, "frame too large");
            return;
        }
        final JsonNode root;
        try {
            root = json.readTree(text);
        } catch (RuntimeException exception) {
            reject(context, "invalid json");
            return;
        }
        if (root.has("kind")) {
            if (!validRelay(root)) {
                reject(context, "invalid relay frame");
                return;
            }
            if (gateway != null) gateway.relay(context, root);
            return;
        }
        if (!validBase(root) || !RemoteProtocol.CONTROL_TYPES.contains(root.path("type").asText())) {
            reject(context, "invalid remote frame");
            return;
        }
        if ("hello".equals(root.path("type").asText())) {
            if (!validHello(root.path("payload"))) {
                reject(context, "invalid hello");
                return;
            }
            if (gateway == null) context.writeAndFlush(new TextWebSocketFrame(helloAck(root)));
            else gateway.hello(context, root);
            return;
        }
        if (gateway != null) gateway.control(context, root);
    }

    @Override
    public void exceptionCaught(ChannelHandlerContext context, Throwable cause) {
        context.close();
    }

    @Override
    public void channelInactive(ChannelHandlerContext context) {
        if (gateway != null) gateway.channelClosed(context.channel());
    }

    @Override
    public void userEventTriggered(ChannelHandlerContext context, Object event) {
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

    private static boolean validBase(JsonNode root) {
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

    private boolean validRelay(JsonNode root) {
        if (root == null || !root.isObject() || root.path("v").asInt(-1) != RemoteProtocol.VERSION
            || !root.path("linkId").isTextual() || !RemoteProtocol.LINK_ID.matcher(root.path("linkId").asText()).matches()
            || !root.path("seq").isIntegralNumber() || root.path("seq").asLong(-1) < 0
            || !root.path("kind").isTextual()) return false;
        String kind = root.path("kind").asText();
        if (!("data".equals(kind) || "ping".equals(kind) || "close".equals(kind))) return false;
        if ("data".equals(kind)) {
            String payload = root.path("payload").asText(null);
            if (payload == null) return false;
            try {
                if (java.util.Base64.getDecoder().decode(payload).length > RemoteProtocol.MAX_RELAY_PAYLOAD_BYTES) return false;
            } catch (IllegalArgumentException exception) {
                return false;
            }
        }
        if ("close".equals(kind) && (!root.path("code").isTextual() || root.path("code").asText().isBlank())) return false;
        return fieldsExactly(root, Set.of("v", "kind", "linkId", "seq", "payload", "code"));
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

    private String helloAck(JsonNode root) {
        var payload = json.createObjectNode()
            .put("peerRole", root.path("payload").path("role").asText())
            .put("protocolSha256", RemoteProtocol.PROTOCOL_SHA256)
            .put("serverTime", System.currentTimeMillis());
        return json.createObjectNode()
            .put("v", RemoteProtocol.VERSION)
            .put("type", "hello.ack")
            .put("id", root.path("id").asText())
            .put("ts", System.currentTimeMillis())
            .set("payload", payload)
            .toString();
    }

    private static void reject(ChannelHandlerContext context, String reason) {
        close(context.channel(), RemoteProtocol.CLOSE_PROTOCOL_ERROR, reason);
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
