package com.owndsh.enterprise.model.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;
import java.util.Objects;

public record ProviderChangeMetadata(
    Operation operation,
    boolean protectedValueChanged,
    long resourceRevision,
    long bootstrapRevision
) implements AuditMetadata {
    public ProviderChangeMetadata {
        Objects.requireNonNull(operation, "operation");
        if (resourceRevision < 0 || bootstrapRevision < 0) throw new IllegalArgumentException("revision 不能为负数");
    }

    public enum Operation { CREATE, UPDATE, ENABLE, DISABLE, DELETE }

    @Override
    public AuditAction action() {
        return AuditAction.PROVIDER_CHANGED;
    }
}
