package com.owndsh.enterprise.remote;

import io.netty.bootstrap.ServerBootstrap;
import io.netty.channel.AdaptiveRecvByteBufAllocator;
import io.netty.channel.Channel;
import io.netty.channel.ChannelInitializer;
import io.netty.channel.ChannelOption;
import io.netty.channel.EventLoopGroup;
import io.netty.channel.group.ChannelGroup;
import io.netty.channel.group.DefaultChannelGroup;
import io.netty.channel.nio.NioEventLoopGroup;
import io.netty.channel.socket.SocketChannel;
import io.netty.channel.socket.nio.NioServerSocketChannel;
import io.netty.handler.codec.http.HttpObjectAggregator;
import io.netty.handler.codec.http.HttpServerCodec;
import io.netty.handler.codec.http.websocketx.WebSocketFrameAggregator;
import io.netty.handler.codec.http.websocketx.WebSocketServerProtocolHandler;
import io.netty.handler.ssl.SslContext;
import io.netty.handler.ssl.SslContextBuilder;
import io.netty.handler.timeout.IdleStateHandler;
import io.netty.util.NettyRuntime;
import io.netty.util.concurrent.DefaultThreadFactory;
import io.netty.util.concurrent.GlobalEventExecutor;
import io.netty.util.concurrent.NonStickyEventExecutorGroup;
import io.netty.util.concurrent.UnorderedThreadPoolEventExecutor;
import org.springframework.context.SmartLifecycle;
import tools.jackson.databind.json.JsonMapper;

import java.util.Set;
import java.util.concurrent.TimeUnit;

public final class RemoteNettyServerLifecycle implements SmartLifecycle {
    private final RemoteNettyProperties properties;
    private final JsonMapper json;
    private final RemotePeerAuthenticator peerAuthenticator;
    private final RemoteGateway gateway;
    private final Set<String> consoleOrigins;
    private final String consoleCookieName;
    private volatile boolean running;
    private EventLoopGroup boss;
    private EventLoopGroup workers;
    private UnorderedThreadPoolEventExecutor commands;
    private Channel channel;
    private ChannelGroup connections;

    public RemoteNettyServerLifecycle(
        RemoteNettyProperties properties,
        JsonMapper json,
        RemotePeerAuthenticator peerAuthenticator,
        RemoteGateway gateway,
        Set<String> consoleOrigins,
        String consoleCookieName
    ) {
        this.properties = properties;
        this.json = json;
        this.peerAuthenticator = peerAuthenticator;
        this.gateway = gateway;
        this.consoleOrigins = Set.copyOf(consoleOrigins);
        this.consoleCookieName = consoleCookieName;
    }

    @Override
    public synchronized void start() {
        if (!properties.isEnabled() || running) return;
        properties.validate();
        gateway.accepting();
        boss = new NioEventLoopGroup(1);
        workers = new NioEventLoopGroup();
        // A socket keeps its FIFO, not a dedicated thread. A slow database
        // read must not stall every socket assigned to the same Netty worker.
        commands = new UnorderedThreadPoolEventExecutor(Math.max(4, NettyRuntime.availableProcessors()),
            new DefaultThreadFactory("owndsh-remote-application"));
        commands.setRemoveOnCancelPolicy(true);
        commands.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
        var ordered = new NonStickyEventExecutorGroup(commands, 32);
        connections = new DefaultChannelGroup(GlobalEventExecutor.INSTANCE, true);
        try {
            SslContext ssl = properties.isTlsEnabled()
                ? SslContextBuilder.forServer(properties.getCertificate().toFile(), properties.getPrivateKey().toFile()).build()
                : null;
            ServerBootstrap bootstrap = new ServerBootstrap()
                .group(boss, workers)
                .channel(NioServerSocketChannel.class)
                .childOption(ChannelOption.TCP_NODELAY, true)
                .childOption(ChannelOption.AUTO_READ, false)
                // Allow a burst of carrier records per manual read without
                // allocating a full relay window for idle control sockets.
                .childOption(ChannelOption.RCVBUF_ALLOCATOR, new AdaptiveRecvByteBufAllocator(1024, 8192, 262144))
                .childHandler(new ChannelInitializer<SocketChannel>() {
                    @Override
                    protected void initChannel(SocketChannel socket) {
                        connections.add(socket);
                        if (ssl != null) socket.pipeline().addLast(ssl.newHandler(socket.alloc()));
                        socket.pipeline().addLast(new HttpServerCodec());
                        socket.pipeline().addLast(new HttpObjectAggregator(properties.getMaxFrameBytes()));
                        socket.pipeline().addLast(ordered, new RemoteUpgradeAuthHandler(properties, peerAuthenticator, consoleOrigins, consoleCookieName));
                        socket.pipeline().addLast(new IdleStateHandler(75, 25, 0));
                        socket.pipeline().addLast(new RemoteUpgradeAuthHandler.CloseTracker());
                        socket.pipeline().addLast(new WebSocketServerProtocolHandler(RemoteProtocol.WEBSOCKET_PATH, null, true, properties.getMaxFrameBytes()));
                        socket.pipeline().addLast(new WebSocketFrameAggregator(properties.getMaxFrameBytes()));
                        socket.pipeline().addLast(ordered, new RemoteWebSocketHandler(json, properties.getMaxFrameBytes(), gateway, commands));
                    }
                });
            channel = bootstrap.bind(properties.getBindAddress(), properties.getPort()).syncUninterruptibly().channel();
            running = true;
        } catch (Exception exception) {
            stop();
            throw new IllegalStateException("failed to bind Remote Netty listener", exception);
        }
    }

    @Override
    public synchronized void stop() {
        running = false;
        if (channel != null) channel.close().awaitUninterruptibly(5, TimeUnit.SECONDS);
        channel = null;
        if (connections != null) {
            gateway.drain();
            connections.forEach(socket -> RemoteWebSocketHandler.close(socket, RemoteProtocol.CLOSE_SERVER_DRAINING, "server draining"));
            connections.newCloseFuture().awaitUninterruptibly(2, TimeUnit.SECONDS);
            connections.close().awaitUninterruptibly(3, TimeUnit.SECONDS);
        }
        if (boss != null) boss.shutdownGracefully(0, 5, TimeUnit.SECONDS).awaitUninterruptibly();
        // Pipeline 的关闭回调会在 socket 和业务 executor 之间传递。
        var socketStop = workers == null ? null : workers.shutdownGracefully(1, 5, TimeUnit.SECONDS);
        if (socketStop != null) socketStop.awaitUninterruptibly();
        if (commands != null) commands.shutdownGracefully(0, 5, TimeUnit.SECONDS).awaitUninterruptibly(5, TimeUnit.SECONDS);
        commands = null;
        boss = null;
        workers = null;
        connections = null;
    }

    @Override public boolean isRunning() { return running; }
    @Override public boolean isAutoStartup() { return true; }
    @Override public int getPhase() { return Integer.MAX_VALUE - 100; }
    @Override public void stop(Runnable callback) { stop(); callback.run(); }
}
