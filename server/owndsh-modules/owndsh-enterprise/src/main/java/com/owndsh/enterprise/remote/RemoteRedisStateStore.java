package com.owndsh.enterprise.remote;

import org.redisson.api.RScript;
import org.redisson.api.RedissonClient;
import org.redisson.client.codec.StringCodec;

import java.time.Duration;
import java.util.List;
import java.util.Optional;

public final class RemoteRedisStateStore {
    private static final String ISSUE_TICKET = """
        local existing = redis.call('GET', KEYS[3])
        if existing then return existing end
        redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[4])
        redis.call('SET', KEYS[2], ARGV[1], 'PX', ARGV[3])
        redis.call('SET', KEYS[3], ARGV[2], 'PX', ARGV[3])
        return ARGV[2]
        """;
    private static final String CONSUME_TICKET = """
        if redis.call('GET', KEYS[1]) ~= ARGV[1] or redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
        local ttl = redis.call('PTTL', KEYS[2])
        if ttl <= 0 then return 0 end
        redis.call('DEL', KEYS[1])
        redis.call('SET', KEYS[2], ARGV[2], 'PX', ttl)
        redis.call('SET', KEYS[3], '1', 'PX', ttl)
        return 1
        """;
    private static final String ACQUIRE_LEASE = """
        if redis.call('GET', KEYS[2]) ~= ARGV[3] or redis.call('GET', KEYS[3]) ~= '1' then return 0 end
        if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
        redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
        redis.call('PEXPIRE', KEYS[2], ARGV[4])
        redis.call('SET', KEYS[3], 'leased', 'PX', ARGV[4])
        return 1
        """;
    private static final String DETACH_LEASE = """
        if redis.call('GET', KEYS[1]) ~= ARGV[1] or redis.call('GET', KEYS[3]) ~= 'leased' then return 0 end
        local ttl = math.min(10000, redis.call('PTTL', KEYS[1]))
        if ttl <= 0 then return 0 end
        redis.call('PEXPIRE', KEYS[1], ttl)
        redis.call('SET', KEYS[3], 'detached', 'KEEPTTL')
        return 1
        """;
    private static final String RELAY_LIFETIME = """
        local ttl = redis.call('PTTL', KEYS[1])
        if ttl <= 0 or redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
        local state = redis.call('GET', KEYS[3])
        if state == 'detached' then return -ttl end
        if state == 'leased' then return ttl end
        return 0
        """;
    private static final String LEASE_GRANT = """
        local state = redis.call('GET', KEYS[3])
        if redis.call('GET', KEYS[1]) ~= ARGV[1] or redis.call('PTTL', KEYS[1]) <= 0
            or (state ~= 'leased' and state ~= 'detached') then return nil end
        return redis.call('GET', KEYS[2])
        """;
    private static final String RENEW_LEASE = """
        local state = redis.call('GET', KEYS[3])
        if redis.call('GET', KEYS[1]) ~= ARGV[1] or redis.call('GET', KEYS[2]) ~= ARGV[3]
            or (state ~= 'leased' and not (ARGV[5] and state == 'detached')) then return 0 end
        if redis.call('PTTL', KEYS[1]) <= 0 then return 0 end
        if ARGV[5] then
            if redis.call('GET', KEYS[4]) ~= ARGV[6] then return 0 end
            redis.call('SET', KEYS[1], ARGV[5], 'PX', ARGV[2])
        else
            redis.call('PEXPIRE', KEYS[1], ARGV[2])
        end
        redis.call('PEXPIRE', KEYS[2], ARGV[4])
        redis.call('SET', KEYS[3], 'leased', 'PX', ARGV[4])
        return 1
        """;
    private static final String RELEASE_LEASE = """
        if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
        return redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
        """;
    private static final String REVOKE_LINK = """
        if ARGV[1] ~= '' then
            if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
            local epoch = redis.call('GET', KEYS[4]) or '0'
            if epoch ~= ARGV[1] then return -tonumber(epoch) - 1 end
        end
        redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
        local epoch = redis.call('INCR', KEYS[4])
        redis.call('PEXPIRE', KEYS[4], 90000)
        return epoch
        """;
    private final RedissonClient redisson;

    public RemoteRedisStateStore(RedissonClient redisson) { this.redisson = redisson; }

    public String issueTicket(String ticketKey, String linkKey, String idempotencyKey,
                              String ticketState, String idempotencyState, Duration stateTtl, Duration ticketTtl) {
        return redisson.getScript(StringCodec.INSTANCE).eval(RScript.Mode.READ_WRITE, ISSUE_TICKET,
            RScript.ReturnType.VALUE, List.of(ticketKey, linkKey, idempotencyKey),
            ticketState, idempotencyState, Long.toString(stateTtl.toMillis()), Long.toString(ticketTtl.toMillis()));
    }

    public Optional<String> read(String key) {
        return Optional.ofNullable(redisson.<String>getBucket(key, StringCodec.INSTANCE).get());
    }

    public Optional<String> consumedLink(String linkId) {
        String consumedKey = "remote:consumed:" + linkId;
        String linkKey = "remote:link:" + linkId;
        var values = redisson.getBuckets(StringCodec.INSTANCE).<String>get(consumedKey, linkKey);
        return values.containsKey(consumedKey) ? Optional.ofNullable(values.get(linkKey)) : Optional.empty();
    }

    public boolean ticketAvailable(String linkId, String digest) {
        return redisson.getKeys().countExists("remote:link:" + linkId, "remote:ticket:" + digest) == 2;
    }

    public boolean consumeTicket(String ticketKey, String linkId, String expectedState, String boundState) {
        return execute(CONSUME_TICKET, List.of(ticketKey, "remote:link:" + linkId, "remote:consumed:" + linkId),
            expectedState, boundState);
    }

    public boolean acquireLease(String linkId, String leaseId, String expectedState, long ttlMillis) {
        return execute(ACQUIRE_LEASE, linkKeys(linkId), leaseId, Long.toString(ttlMillis), expectedState,
            Long.toString(ttlMillis + 30_000));
    }

    public void detachLease(String linkId, String leaseId) {
        execute(DETACH_LEASE, linkKeys(linkId), leaseId);
    }

    // Negative TTL identifies a detached control channel. Zero is always a denial.
    public long relayLifetime(String linkId, String expectedState) {
        return redisson.getScript(StringCodec.INSTANCE).<Long>eval(RScript.Mode.READ_WRITE,
            RELAY_LIFETIME, RScript.ReturnType.LONG, linkKeys(linkId), expectedState);
    }

    public Optional<String> leaseGrant(String linkId, String leaseId) {
        String grant = redisson.getScript(StringCodec.INSTANCE).eval(RScript.Mode.READ_WRITE, LEASE_GRANT,
            RScript.ReturnType.VALUE, linkKeys(linkId), leaseId);
        return Optional.ofNullable(grant);
    }

    public boolean rotateLease(String linkId, String leaseId, String nextLeaseId, String expectedState,
                               String deviceId, String presence, long ttlMillis) {
        var keys = new java.util.ArrayList<>(linkKeys(linkId));
        keys.add("remote:presence:" + deviceId);
        return execute(RENEW_LEASE, keys, leaseId, Long.toString(ttlMillis), expectedState,
            Long.toString(ttlMillis + 30_000), nextLeaseId, presence);
    }

    public boolean renewLease(String linkId, String leaseId, String expectedState, long ttlMillis) {
        return execute(RENEW_LEASE, linkKeys(linkId), leaseId, Long.toString(ttlMillis), expectedState,
            Long.toString(ttlMillis + 30_000));
    }

    public void releaseLease(String linkId, String leaseId) {
        execute(RELEASE_LEASE, linkKeys(linkId), leaseId);
    }

    public void revokeLink(String linkId) {
        revokeLink(linkId, "");
    }

    public long revokeLink(String linkId, long expectedRevision) {
        return revokeLink(linkId, Long.toString(expectedRevision));
    }

    private long revokeLink(String linkId, String expectedRevision) {
        return redisson.getScript(StringCodec.INSTANCE).<Long>eval(RScript.Mode.READ_WRITE, REVOKE_LINK,
            RScript.ReturnType.LONG, List.of("remote:link:" + linkId, "remote:lease:" + linkId,
                "remote:consumed:" + linkId, "remote:revoke:" + linkId), expectedRevision);
    }

    public void removePresence(String deviceId) {
        redisson.getBucket("remote:presence:" + deviceId).delete();
    }

    public void updatePresence(String key, String state, long ttlMillis) {
        redisson.getBucket(key, StringCodec.INSTANCE).set(state, Duration.ofMillis(ttlMillis));
    }

    private boolean execute(String script, List<Object> keys, Object... arguments) {
        Long result = redisson.getScript(StringCodec.INSTANCE).eval(RScript.Mode.READ_WRITE, script, RScript.ReturnType.LONG, keys, arguments);
        return Long.valueOf(1).equals(result);
    }

    private static List<Object> linkKeys(String linkId) {
        return List.of("remote:lease:" + linkId, "remote:link:" + linkId, "remote:consumed:" + linkId);
    }
}
