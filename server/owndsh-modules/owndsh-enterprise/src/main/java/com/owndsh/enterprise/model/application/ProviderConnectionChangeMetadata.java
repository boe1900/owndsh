package com.owndsh.enterprise.model.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

import java.util.Objects;

public record ProviderConnectionChangeMetadata(
    long connectionId,
    long providerId,
    Operation operation,
    boolean secretReplaced,
    long resourceRevision,
    long bootstrapRevision
) implements AuditMetadata {
    public ProviderConnectionChangeMetadata {
        if (connectionId <= 0 || providerId <= 0) throw new IllegalArgumentException("连接和供应商 ID 必须为正数");
        Objects.requireNonNull(operation, "operation");
        if (resourceRevision < 0 || bootstrapRevision < 0) throw new IllegalArgumentException("revision 不能为负数");
    }

    public enum Operation { CREATE, UPDATE, ENABLE, DISABLE, DELETE }

    @Override
    public AuditAction action() {
        return AuditAction.MODEL_CONNECTION_CHANGED;
    }
}
