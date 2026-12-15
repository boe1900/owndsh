package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.domain.RemoteControlException;
import org.redisson.api.RedissonClient;
import org.redisson.client.codec.StringCodec;
import tools.jackson.databind.json.JsonMapper;

import java.time.Duration;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/** A route belongs to a single host socket, including after a restart at the same IP. */
final class RemoteOwners {
    static final Duration TTL = Duration.ofSeconds(RemoteProtocol.PRESENCE_TTL_SECONDS);
    record Route(String address, int port, UUID generation) {
        Route {
            if (!RemoteClusterProperties.validAddress(address, port) || generation == null) {
                throw new IllegalArgumentException("invalid remote route");
            }
        }
    }

    private final RedissonClient redis;
    private final JsonMapper json;
    private final RemoteClusterProperties local;

    RemoteOwners(RedissonClient redis, JsonMapper json, RemoteClusterProperties local) {
        this.redis = redis;
        this.json = json;
        this.local = local;
    }

    private String key(String id) {
        if (!RemoteProtocol.DEVICE_ID.matcher(id).matches()) throw new RemoteControlException("ENT_REMOTE_UNAVAILABLE");
        return "remote:owner:" + id;
    }

    Route find(String id) {
        String raw = redis.<String>getBucket(key(id), StringCodec.INSTANCE).get();
        return raw == null ? null : json.readValue(raw, Route.class);
    }

    boolean local(Route route) {
        return local.port() == route.port() && local.address().equals(route.address());
    }

    Route claim(String id) {
        return locked(id, () -> {
            Route next = new Route(local.address(), local.port(), UUID.randomUUID());
            // Until a fresh presence is published the previous key must not grant new tickets.
            redis.getBucket("remote:presence:" + id).delete();
            redis.<String>getBucket(key(id), StringCodec.INSTANCE).set(json.writeValueAsString(next), TTL);
            return next;
        });
    }

    // Serialize the presence DB/Redis side effects with replacement and close.
    // There is no distributed lock in the relay path.
    boolean publish(String id, Route expected, Supplier<Boolean> update) {
        return locked(id, () -> {
            if (!expected.equals(find(id))) return false;
            boolean accepted = update.get();
            if (accepted) redis.getBucket(key(id)).expire(TTL);
            return accepted;
        });
    }

    <T> Optional<T> ifCurrent(String id, Route expected, Supplier<Optional<T>> work) {
        return locked(id, () -> expected.equals(find(id)) ? work.get() : Optional.empty());
    }

    void release(String id, Route expected, Runnable cleanup) {
        locked(id, () -> {
            if (expected.equals(find(id))) {
                redis.getBucket(key(id)).delete();
                cleanup.run();
            }
            return null;
        });
    }

    private <T> T locked(String id, Supplier<T> work) {
        var lock = redis.getLock(key(id) + ":lock");
        try {
            if (!lock.tryLock(2, TimeUnit.SECONDS)) throw new RemoteControlException("ENT_REMOTE_UNAVAILABLE");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new RemoteControlException("ENT_REMOTE_UNAVAILABLE");
        }
        try { return work.get(); }
        finally { lock.unlock(); }
    }
}
