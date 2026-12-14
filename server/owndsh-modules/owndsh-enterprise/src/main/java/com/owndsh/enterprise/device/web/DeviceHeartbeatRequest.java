package com.owndsh.enterprise.device.web;

import com.owndsh.enterprise.device.application.DeviceHeartbeat;

import java.time.Instant;

public record DeviceHeartbeatRequest(
    String harnessVersion,
    String enterpriseBundleVersion,
    long desiredRevision,
    String pluginInventoryDigest,
    long pendingSessionEvents,
    Instant lastSuccessfulSyncAt
) {
    public DeviceHeartbeat toHeartbeat() {
        return new DeviceHeartbeat(
            harnessVersion,
            enterpriseBundleVersion,
            desiredRevision,
            pluginInventoryDigest,
            pendingSessionEvents,
            lastSuccessfulSyncAt
        );
    }
}
