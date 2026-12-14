package com.owndsh.enterprise.device.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

public record DeviceEnrollmentMetadata(String platform, boolean created) implements AuditMetadata {
    @Override
    public AuditAction action() {
        return AuditAction.DEVICE_ENROLLED;
    }
}
