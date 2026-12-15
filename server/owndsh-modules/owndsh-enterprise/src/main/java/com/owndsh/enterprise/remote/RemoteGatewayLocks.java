package com.owndsh.enterprise.remote;

import java.util.Map;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;
import java.util.concurrent.locks.ReentrantReadWriteLock;

/**
 * One active link per peer. Acquire both endpoints in a consistent order and
 * retry if a link was replaced while waiting. Only lifecycle changes exclude
 * all traffic. Slots are retained for holders and waiters, never for idle IDs.
 */
final class RemoteGatewayLocks {
    private static final class Slot {
        final ReentrantLock lock = new ReentrantLock();
        int references;
    }

    private final ConcurrentHashMap<String, Slot> slots = new ConcurrentHashMap<>();
    private final ReentrantReadWriteLock lifecycle = new ReentrantReadWriteLock();
    private final Map<String, RemoteGatewayLink> links;

    RemoteGatewayLocks(Map<String, RemoteGatewayLink> byPeer) { links = byPeer; }

    interface Scope extends AutoCloseable {
        @Override void close();
    }

    Scope exclusive() {
        lifecycle.writeLock().lock();
        return lifecycle.writeLock()::unlock;
    }

    Scope peer(String id) {
        if (id == null) return acquire(new String[0]);
        while (true) {
            var link = links.get(id);
            // Device IDs are decimal, followed by ctl_ and rln_ in sort order.
            var scope = acquire(link == null ? new String[]{id} : new String[]{link.hostId, link.controllerId, link.linkId});
            if (links.get(id) == link) return scope;
            scope.close();
        }
    }

    // A connect or resume can encounter an occupied host or controller. Its
    // existing partner may need to be closed during authorization.
    Scope connect(String controller, String host, String linkId) {
        while (true) {
            var left = links.get(controller);
            var right = links.get(host);
            var keys = new TreeSet<String>();
            keys.add(controller);
            keys.add(host);
            keys.add(linkId);
            if (left != null) { keys.add(left.otherId(controller)); keys.add(left.linkId); }
            if (right != null) { keys.add(right.otherId(host)); keys.add(right.linkId); }
            var scope = acquire(keys.toArray(String[]::new));
            if (links.get(controller) == left && links.get(host) == right) return scope;
            scope.close();
        }
    }

    private Scope acquire(String[] keys) {
        lifecycle.readLock().lock();
        for (String key : keys) {
            // Never wait for a peer inside a map computation.
            Slot slot = slots.compute(key, (id, present) -> {
                var value = present == null ? new Slot() : present;
                value.references++;
                return value;
            });
            slot.lock.lock();
        }
        return () -> {
            for (int i = keys.length - 1; i >= 0; i--) {
                String key = keys[i];
                slots.get(key).lock.unlock();
                slots.compute(key, (id, slot) -> --slot.references == 0 ? null : slot);
            }
            lifecycle.readLock().unlock();
        };
    }
}
