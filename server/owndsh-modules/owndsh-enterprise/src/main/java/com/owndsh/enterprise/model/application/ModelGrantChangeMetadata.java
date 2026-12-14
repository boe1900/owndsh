package com.owndsh.enterprise.model.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;
import com.owndsh.enterprise.model.domain.GrantSubjectType;
import com.owndsh.enterprise.model.domain.ModelStatus;

import java.util.Objects;

public record ModelGrantChangeMetadata(
    Operation operation,
    GrantSubjectType subjectType,
    ModelStatus status,
    long resourceRevision,
    long bootstrapRevision
) implements AuditMetadata {
    public ModelGrantChangeMetadata {
        Objects.requireNonNull(operation, "operation");
        Objects.requireNonNull(subjectType, "subjectType");
        Objects.requireNonNull(status, "status");
        if (resourceRevision < 0 || bootstrapRevision < 0) throw new IllegalArgumentException("revision 不能为负数");
    }

    public enum Operation { CREATE, UPDATE, DELETE }

    @Override
    public AuditAction action() {
        return AuditAction.MODEL_GRANT_CHANGED;
    }
}
