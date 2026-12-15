package com.owndsh.enterprise.remote;

import io.netty.buffer.Unpooled;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** Isolate gateway contention from networking, encryption and database throughput. */
final class BenchIsolation extends RemoteGatewayFixture {
    public static void main(String[] args) throws Exception {
        try (var slow = new Pair()) {
            var others = new ArrayList<Pair>();
            try {
                start(slow);
                for (int i = 0; i < 256; i++) {
                    String suffix = String.format(Locale.ROOT, "%026d", i);
                    var peer = new Pair(slow, Integer.toString(10000 + i), "ctl_" + suffix, "rln_" + suffix);
                    others.add(peer);
                    start(peer);
                    forward(peer, 0);
                }
                for (int n = 1; n <= 6; n++) measure(slow, others, n);
            } finally { others.forEach(Pair::close); }
        }
    }

    private static void start(Pair peer) {
        peer.connect();
        peer.handshake();
        peer.acquire();
    }

    private static void forward(Pair peer, int sequence) {
        peer.controller.writeInbound(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(relayBytes(peer.linkId, sequence, 17))));
        assertRelay(peer.host, peer.linkId, sequence);
    }

    private static void measure(Pair slow, List<Pair> others, int n) throws Exception {
        var entered = new CountDownLatch(1);
        var times = new long[others.size()];
        try (var pool = Executors.newFixedThreadPool(17)) {
            slow.authorizer.leaseCheck = () -> {
                if (entered.getCount() == 0) return;
                entered.countDown();
                try { Thread.sleep(300); }
                catch (InterruptedException ex) { throw new AssertionError(ex); }
            };
            var renewal = pool.submit(() -> send(slow.controller, "connection.lease.renew", slow.lease()));
            if (!entered.await(5, TimeUnit.SECONDS)) throw new AssertionError("renewal never started");
            long begin = System.nanoTime();
            var tasks = new ArrayList<java.util.concurrent.Future<?>>();
            for (int i = 0; i < others.size(); i++) {
                int index = i;
                tasks.add(pool.submit(() -> {
                    forward(others.get(index), n);
                    times[index] = System.nanoTime() - begin;
                }));
            }
            for (var task : tasks) task.get(5, TimeUnit.SECONDS);
            renewal.get(5, TimeUnit.SECONDS);
            read(slow.host);
            read(slow.controller);
            slow.authorizer.leaseCheck = () -> {};
            Arrays.sort(times);
            if (n > 1) System.out.printf(Locale.ROOT,
                "{\"round\":%d,\"connections\":%d,\"delayMs\":300,\"p50Ms\":%.3f,\"p95Ms\":%.3f,\"maxMs\":%.3f}%n",
                n - 1, times.length, times[127] / 1e6, times[243] / 1e6, times[255] / 1e6);
        }
    }
}
