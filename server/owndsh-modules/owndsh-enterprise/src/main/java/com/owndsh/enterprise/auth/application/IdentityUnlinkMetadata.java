package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;

import java.util.Objects;

public record IdentityUnlinkMetadata(
    IdentitySourceType sourceType,
    long previousRevision,
    long currentRevision
) implements AuditMetadata {
    public IdentityUnlinkMetadata {
        Objects.requireNonNull(sourceType, "sourceType");
        if (previousRevision < 0 || currentRevision != previousRevision + 1) {
            throw new IllegalArgumentException("身份解绑 revision 非法");
        }
    }

    @Override
    public AuditAction action() {
        return AuditAction.USER_UNLINKED;
    }
}
