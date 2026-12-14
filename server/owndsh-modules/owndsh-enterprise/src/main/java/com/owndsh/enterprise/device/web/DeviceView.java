package com.owndsh.enterprise.device.web;

import com.owndsh.enterprise.device.domain.DeviceStatus;
import com.owndsh.enterprise.device.domain.EnterpriseDevice;

import java.time.Instant;
import java.util.UUID;

public record DeviceView(
    String id,
    String userId,
    String username,
    String displayName,
    UUID installationId,
    String name,
    String platform,
    String harnessVersion,
    String enterpriseBundleVersion,
    long desiredRevision,
    String pluginInventoryDigest,
    long pendingSessionEvents,
    Instant lastSuccessfulSyncAt,
    DeviceStatus status,
    Instant lastSeenAt,
    Instant revokedAt,
    long revision
) {
    public static DeviceView from(EnterpriseDevice device) {
        return new DeviceView(
            Long.toString(device.id()),
            Long.toString(device.userId()),
            device.username(),
            device.displayName(),
            device.installationId(),
            device.name(),
            device.platform(),
            device.harnessVersion(),
            device.enterpriseBundleVersion(),
            device.desiredRevision(),
            device.pluginInventoryDigest(),
            device.pendingSessionEvents(),
            device.lastSuccessfulSyncAt(),
            device.status(),
            device.lastSeenAt(),
            device.revokedAt(),
            device.revision()
        );
    }
}
