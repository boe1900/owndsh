package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.domain.RemoteControlException;
import io.grpc.Status;
import io.grpc.stub.CallStreamObserver;
import io.grpc.stub.ClientCallStreamObserver;
import io.grpc.stub.ClientResponseObserver;
import io.grpc.stub.ServerCallStreamObserver;
import io.grpc.stub.StreamObserver;

import java.util.ArrayDeque;
import java.util.concurrent.atomic.AtomicBoolean;

/** One ordered RPC per controller socket. Only one writer can call gRPC at a time. */
final class RemotePipe implements ClientResponseObserver<byte[], byte[]> {
    interface Receiver {
        void receive(RemotePipe pipe, byte[] message);
        void ended(RemotePipe pipe, int code);
    }

    private final Receiver receiver;
    private final ArrayDeque<byte[]> pending = new ArrayDeque<>();
    private final AtomicBoolean ended = new AtomicBoolean();
    private CallStreamObserver<byte[]> output;
    private int bytes;
    private boolean stopped;

    RemotePipe(Receiver receiver) { this.receiver = receiver; }

    @Override public void beforeStart(ClientCallStreamObserver<byte[]> output) { attach(output); }

    void accept(StreamObserver<byte[]> response) {
        var server = (ServerCallStreamObserver<byte[]>) response;
        attach(server);
        server.setOnCancelHandler(() -> finish(RemoteProtocol.CLOSE_SERVER_DRAINING));
    }

    private synchronized void attach(CallStreamObserver<byte[]> output) {
        this.output = output;
        output.setOnReadyHandler(this::flush);
    }

    synchronized boolean active() { return !stopped; }

    synchronized boolean send(byte[] packet) {
        if (stopped) return false;
        if (pending.size() >= 256 || packet.length > 4 * 1024 * 1024 - bytes) {
            stop(RemoteProtocol.CLOSE_SERVER_DRAINING);
            return false;
        }
        pending.addLast(packet);
        bytes += packet.length;
        flush();
        return !stopped;
    }

    private synchronized void flush() {
        try {
            while (!stopped && !pending.isEmpty() && output.isReady()) {
                byte[] value = pending.removeFirst();
                bytes -= value.length;
                output.onNext(value);
            }
        } catch (RuntimeException failure) {
            stop(RemoteProtocol.CLOSE_SERVER_DRAINING);
        }
    }

    synchronized void stop(int code) {
        if (stopped) return;
        stopped = true;
        pending.clear();
        bytes = 0;
        try {
            if (output instanceof ClientCallStreamObserver<byte[]> client) {
                // A half-close is an explicit terminal disconnect. Cancellation
                // also covers an unannounced loss of the entire ingress process.
                if (code == RemoteProtocol.CLOSE_SERVER_DRAINING) client.cancel("ingress lost", null);
                else client.onCompleted();
            } else if (output != null) {
                Status status = code == RemoteProtocol.CLOSE_SERVER_DRAINING ? Status.UNAVAILABLE : Status.PERMISSION_DENIED;
                output.onError(status.asRuntimeException());
            }
        } catch (RuntimeException ignored) {
            // The other endpoint already closed this call.
        }
    }

    @Override public void onNext(byte[] message) {
        if (!active()) return;
        try { receiver.receive(this, message); }
        catch (RemoteControlException unavailable) { finish(RemoteProtocol.CLOSE_SERVER_DRAINING); }
        catch (RuntimeException rejected) { finish(RemoteProtocol.CLOSE_AUTH_UNAVAILABLE); }
    }

    @Override public void onError(Throwable error) {
        finish(Status.fromThrowable(error).getCode() == Status.Code.PERMISSION_DENIED
            ? RemoteProtocol.CLOSE_AUTH_UNAVAILABLE : RemoteProtocol.CLOSE_SERVER_DRAINING);
    }

    @Override public void onCompleted() { finish(RemoteProtocol.CLOSE_NORMAL); }

    private void finish(int code) {
        stop(code);
        // Never call back into the gateway while holding the stream monitor.
        if (ended.compareAndSet(false, true)) receiver.ended(this, code);
    }
}
