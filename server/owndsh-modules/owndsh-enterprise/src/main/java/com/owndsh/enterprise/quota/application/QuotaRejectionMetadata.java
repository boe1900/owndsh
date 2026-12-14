package com.owndsh.enterprise.quota.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

public record QuotaRejectionMetadata(
    QuotaExceededException.Kind kind,
    long policyId,
    long estimatedTokens
) implements AuditMetadata {
    public QuotaRejectionMetadata {
        if (kind == null || policyId <= 0 || estimatedTokens <= 0) {
            throw new IllegalArgumentException("quota rejection metadata 非法");
        }
    }

    @Override
    public AuditAction action() {
        return AuditAction.QUOTA_REJECTED;
    }
}
