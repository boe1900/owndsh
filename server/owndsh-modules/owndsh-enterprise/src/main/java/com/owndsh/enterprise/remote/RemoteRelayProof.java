package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.RemoteGatewayTransport.Peer;

import java.util.Objects;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * One positive result per link or ingress pipe. Opposite directions share a
 * refresh, but unrelated links and control commands never wait on this lock.
 */
final class RemoteRelayProof {
    private static final long MAX_AGE = TimeUnit.MILLISECONDS.toNanos(250);
    private volatile Grant last;

    // A hot pair can refresh on its control executor before the hard limit.
    // A slow refresh never extends the previous grant, even by one packet.
    boolean refreshDue(long now) {
        Grant grant = last;
        return grant != null && now - grant.started >= TimeUnit.MILLISECONDS.toNanos(180)
            && grant.fresh(now);
    }

    record Decision(Peer unauthorized, boolean active, long lifetimeNanos) {
        Decision(Peer unauthorized, boolean active) { this(unauthorized, active, MAX_AGE); }
        static final Decision ALLOWED = new Decision(null, true);
    }

    record Grant(Peer host, Peer controller, String leaseId, BooleanSupplier hostSession,
                 BooleanSupplier controllerSession, long started, Decision decision) {
        boolean fresh(long now) {
            long elapsed = now - started;
            return elapsed >= 0 && elapsed < Math.min(MAX_AGE, decision.lifetimeNanos())
                && hostSession == session(host) && controllerSession == session(controller);
        }
    }

    // A peer is immutable and includes the exact socket, identity, route
    // generation and inbound pipe. A changed session binding also forces a read.
    private static BooleanSupplier session(Peer peer) {
        return peer == null || peer.inbound() != null ? null : peer.channel().attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).get();
    }

    // Never dispatch a stale result, even if it was fresh when the read
    // completed. One fresh read absorbs a scheduling pause or a slow first
    // query. Only the authorization is retried, never the packet.
    void dispatch(RemoteGateway gateway, Peer host, Peer controller, String leaseId, LongSupplier nanos,
                  Supplier<Decision> check, Consumer<Decision> accept, Consumer<RuntimeException> unavailable) {
        dispatch(gateway, host, controller, leaseId, nanos, check, accept, unavailable, false);
    }

    void dispatch(RemoteGateway gateway, Peer host, Peer controller, String leaseId, LongSupplier nanos,
                  Supplier<Decision> check, Consumer<Decision> accept, Consumer<RuntimeException> unavailable,
                  boolean refresh) {
        String owner = host == null ? controller.peerId() : host.peerId();
        for (int attempt = 0; attempt < 2; attempt++) {
            Grant grant;
            try {
                Grant cached = last;
                grant = !refresh && matches(cached, host, controller, leaseId, nanos.getAsLong())
                    ? cached : verify(host, controller, leaseId, nanos, check, refresh);
            } catch (RuntimeException failure) {
                try (var scope = gateway.locks.peer(owner)) { unavailable.accept(failure); }
                return;
            }
            try (var scope = gateway.locks.peer(owner)) {
                if (!grant.decision.active() || (grant == last && grant.fresh(nanos.getAsLong()))) {
                    accept.accept(grant.decision);
                    return;
                }
            }
        }
        try (var scope = gateway.locks.peer(owner)) { unavailable.accept(null); }
    }

    private boolean matches(Grant grant, Peer host, Peer controller, String leaseId, long now) {
        return grant != null && grant.host == host && grant.controller == controller
            && Objects.equals(grant.leaseId, leaseId) && grant.fresh(now);
    }

    private synchronized Grant verify(Peer host, Peer controller, String leaseId, LongSupplier nanos,
                                      Supplier<Decision> check, boolean refresh) {
        long started = nanos.getAsLong();
        if (matches(last, host, controller, leaseId, started) && !(refresh && refreshDue(started))) return last;
        try {
            var result = new Grant(host, controller, leaseId, session(host), session(controller), started, check.get());
            last = result.decision.active() ? result : null;
            return result;
        } catch (RuntimeException failure) {
            last = null;
            throw failure;
        }
    }
}
