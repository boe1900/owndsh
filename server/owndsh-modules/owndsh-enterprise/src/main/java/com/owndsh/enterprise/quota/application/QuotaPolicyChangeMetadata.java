package com.owndsh.enterprise.quota.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;
import com.owndsh.enterprise.quota.domain.QuotaStatus;
import com.owndsh.enterprise.quota.domain.QuotaSubjectType;

public record QuotaPolicyChangeMetadata(
    QuotaSubjectType subjectType,
    QuotaStatus status,
    long previousRevision,
    long currentRevision
) implements AuditMetadata {
    public QuotaPolicyChangeMetadata {
        if (previousRevision < -1 || currentRevision < 0 || currentRevision != previousRevision + 1) {
            throw new IllegalArgumentException("quota revision 变化非法");
        }
    }

    @Override
    public AuditAction action() {
        return AuditAction.QUOTA_CHANGED;
    }
}
