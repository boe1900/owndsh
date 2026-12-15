package com.owndsh.enterprise.remote;

import io.netty.channel.ChannelDuplexHandler;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelPromise;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketFrame;

import java.nio.channels.ClosedChannelException;
import java.util.ArrayList;
import java.util.List;

final class RemotePendingWrites extends ChannelDuplexHandler {
    final List<Write> writes = new ArrayList<>();
    boolean holdClose;
    boolean keepPendingOnClose;
    boolean failText;
    boolean throwBinary;
    int closes;

    @Override
    public void write(ChannelHandlerContext context, Object message, ChannelPromise promise) {
        if (message instanceof CloseWebSocketFrame) {
            closes++;
            if (!holdClose) {
                context.write(message, promise);
                return;
            }
        }
        if (message instanceof WebSocketFrame frame) {
            Write write = new Write(frame, promise);
            writes.add(write);
            if (frame instanceof BinaryWebSocketFrame && throwBinary) {
                frame.release();
                throw new IllegalStateException("outbound handler failed after consuming frame");
            }
            if (frame instanceof TextWebSocketFrame && failText) write.fail();
            return;
        }
        context.write(message, promise);
    }

    @Override
    public void channelInactive(ChannelHandlerContext context) {
        if (!keepPendingOnClose) failPending();
        context.fireChannelInactive();
    }

    void failPending() {
        for (Write write : List.copyOf(writes)) if (!write.promise.isDone()) write.fail();
    }

    long binaryCount() { return writes.stream().filter(write -> write.frame instanceof BinaryWebSocketFrame).count(); }

    long textCount() { return writes.stream().filter(write -> write.frame instanceof TextWebSocketFrame).count(); }

    record Write(WebSocketFrame frame, ChannelPromise promise) {
        void succeed() { frame.release(); promise.setSuccess(); }
        void fail() { frame.release(); promise.setFailure(new ClosedChannelException()); }
    }
}
