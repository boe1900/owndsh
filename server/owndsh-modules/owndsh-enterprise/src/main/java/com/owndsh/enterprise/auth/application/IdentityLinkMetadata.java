package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;

import java.util.Objects;

/**
 * 外部身份绑定审计元数据。
 */
public record IdentityLinkMetadata(
    IdentitySourceType sourceType,
    boolean userProvisioned,
    int externalGroupCount,
    int mappedGroupCount,
    int unmappedGroupCount,
    boolean departmentConflict
) implements AuditMetadata {
    public IdentityLinkMetadata {
        Objects.requireNonNull(sourceType, "sourceType");
        if (externalGroupCount < 0 || mappedGroupCount < 0 || unmappedGroupCount < 0) {
            throw new IllegalArgumentException("组计数不能为负数");
        }
    }

    @Override
    public AuditAction action() {
        return AuditAction.USER_LINKED;
    }
}
