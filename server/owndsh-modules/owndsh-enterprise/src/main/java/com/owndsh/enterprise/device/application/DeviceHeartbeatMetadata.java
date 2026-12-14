package com.owndsh.enterprise.device.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

public record DeviceHeartbeatMetadata(
    long desiredRevision,
    long pendingSyncItems,
    boolean hasSuccessfulSync
) implements AuditMetadata {
    @Override
    public AuditAction action() {
        return AuditAction.DEVICE_HEARTBEAT;
    }
}
