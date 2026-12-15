package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.auth.web.AdminSessionCookie;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.handler.codec.http.DefaultFullHttpResponse;
import io.netty.handler.codec.http.HttpHeaderNames;
import io.netty.handler.codec.http.HttpResponseStatus;
import io.netty.handler.codec.http.HttpVersion;
import io.netty.handler.codec.http.HttpRequest;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.util.AttributeKey;
import io.netty.util.ReferenceCountUtil;

import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.BooleanSupplier;

public final class RemoteUpgradeAuthHandler extends ChannelInboundHandlerAdapter {
    public static final AttributeKey<RemotePeerIdentity> PEER_IDENTITY = AttributeKey.valueOf("owndsh.remote.peerIdentity");
    public static final AttributeKey<BooleanSupplier> SESSION_ACTIVE = AttributeKey.valueOf("owndsh.remote.sessionActive");
    private final String allowedOrigin;
    private final Set<String> consoleOrigins;
    private final String consoleCookieName;
    private final RemotePeerAuthenticator authenticator;

    public RemoteUpgradeAuthHandler(
        RemoteNettyProperties properties,
        RemotePeerAuthenticator authenticator,
        Set<String> consoleOrigins,
        String consoleCookieName
    ) {
        this.allowedOrigin = properties.getAllowedOrigin();
        this.authenticator = Objects.requireNonNull(authenticator, "authenticator");
        this.consoleOrigins = Set.copyOf(consoleOrigins);
        this.consoleCookieName = Objects.requireNonNull(consoleCookieName, "consoleCookieName");
    }

    // Keep the tiny close observer on the I/O loop when the HTTP authenticator
    // is removed. Netty consumes close frames before the application handler.
    static final class CloseTracker extends ChannelInboundHandlerAdapter {
        @Override public void channelRead(ChannelHandlerContext context, Object message) {
            if (message instanceof CloseWebSocketFrame) RemoteWebSocketHandler.markClosing(context.channel());
            context.fireChannelRead(message);
        }
    }

    @Override
    public void channelRead(ChannelHandlerContext context, Object message) {
        if (message instanceof HttpRequest request) {
            String bearer = bearerToken(request.headers().get(HttpHeaderNames.AUTHORIZATION));
            if (!allowsOrigin(request, bearer == null)) {
                reject(context, message, HttpResponseStatus.FORBIDDEN);
                return;
            }
            String token = bearer != null ? bearer : cookieToken(request.headers().get(HttpHeaderNames.COOKIE));
            Optional<RemotePeerIdentity> identity = token == null ? Optional.empty() : authenticator.authenticate(token);
            if (bearer == null) identity = identity.filter(peer -> "console".equals(peer.deviceType()));
            if (identity.isEmpty()) {
                reject(context, message, HttpResponseStatus.UNAUTHORIZED);
                return;
            }
            RemotePeerIdentity peer = identity.get();
            context.channel().attr(PEER_IDENTITY).set(peer);
            context.channel().attr(SESSION_ACTIVE).set(() -> authenticator.authenticate(token).filter(peer::equals).isPresent());
        }
        context.fireChannelRead(message);
    }

    private static void reject(ChannelHandlerContext context, Object message, HttpResponseStatus status) {
        ReferenceCountUtil.release(message);
        var response = new DefaultFullHttpResponse(HttpVersion.HTTP_1_1, status);
        response.headers().setInt(HttpHeaderNames.CONTENT_LENGTH, 0);
        response.headers().set(HttpHeaderNames.CONNECTION, "close");
        context.writeAndFlush(response).addListener(ChannelFutureListener.CLOSE);
    }

    private boolean allowsOrigin(HttpRequest request, boolean cookieAuth) {
        if (!cookieAuth && allowedOrigin.isBlank()) return true;
        List<String> origins = request.headers().getAll(HttpHeaderNames.ORIGIN);
        if (origins.size() != 1) return false;
        String origin = origins.getFirst();
        if (cookieAuth && (origin.isBlank() || "null".equals(origin))) return false;
        return allowedOrigin.isBlank() ? consoleOrigins.contains(origin) : allowedOrigin.equals(origin);
    }

    private static String bearerToken(String authorization) {
        if (authorization == null || !authorization.startsWith("Bearer ") || authorization.length() <= 7) return null;
        String token = authorization.substring(7).trim();
        return token.isBlank() ? null : token;
    }

    private String cookieToken(String cookieHeader) {
        if (cookieHeader == null || cookieHeader.isBlank()) return null;
        for (String pair : cookieHeader.split(";")) {
            String value = pair.trim();
            int separator = value.indexOf('=');
            if (separator <= 0) continue;
            String name = value.substring(0, separator);
            if (!consoleCookieName.equals(name)) continue;
            String token = value.substring(separator + 1).trim();
            return AdminSessionCookie.isValidValue(token) ? token : null;
        }
        return null;
    }
}
