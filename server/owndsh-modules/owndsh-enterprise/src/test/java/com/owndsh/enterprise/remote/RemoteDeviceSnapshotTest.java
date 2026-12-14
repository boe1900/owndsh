package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.device.domain.DeviceStatus;
import com.owndsh.enterprise.remote.domain.RemoteDeviceSnapshot;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Tag;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

@Tag("dev")
class RemoteDeviceSnapshotTest {
    private static final Instant NOW = Instant.parse("2026-11-07T09:00:00Z");

    @Test
    void requiresFreshPresenceAndEnabledHost() {
        RemoteDeviceSnapshot value = snapshot(true, true, DeviceStatus.ACTIVE, NOW.minusSeconds(10));
        assertTrue(value.connectable(NOW));
        assertFalse(snapshot(false, true, DeviceStatus.ACTIVE, NOW.minusSeconds(10)).connectable(NOW));
        assertFalse(snapshot(true, true, DeviceStatus.ACTIVE, NOW.minusSeconds(91)).connectable(NOW));
        assertFalse(snapshot(true, true, DeviceStatus.REVOKED, NOW.minusSeconds(10)).connectable(NOW));
    }

    private static RemoteDeviceSnapshot snapshot(boolean online, boolean enabled, DeviceStatus status, Instant presence) {
        return new RemoteDeviceSnapshot(9001, "tenant", 7, UUID.randomUUID(), "host", "linux", status,
            online, enabled, List.of("remote.connect"), List.of("relay"), 1, presence, 0);
    }
}
