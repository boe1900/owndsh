package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;

import java.util.Objects;

/**
 * 身份配置变更审计元数据。
 */
public record IdentityChangeMetadata(
    Operation operation,
    IdentitySourceType sourceType,
    boolean protectedValueChanged,
    long resourceRevision,
    long bootstrapRevision
) implements AuditMetadata {
    public IdentityChangeMetadata {
        Objects.requireNonNull(operation, "operation");
        Objects.requireNonNull(sourceType, "sourceType");
        if (resourceRevision < 0 || bootstrapRevision < 0) {
            throw new IllegalArgumentException("revision 不能为负数");
        }
    }

    public enum Operation {
        CREATE,
        UPDATE,
        ENABLE,
        DISABLE,
        GROUP_MAPPING_CREATE,
        GROUP_MAPPING_DELETE
    }

    @Override
    public AuditAction action() {
        return AuditAction.IDENTITY_SOURCE_CHANGED;
    }
}
