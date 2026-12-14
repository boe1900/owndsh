package com.owndsh.enterprise.quota.domain;

import java.util.Objects;

public record UsageLedgerMetadata(
    UsageLedger ledger,
    String username,
    String userDisplayName,
    Long departmentId,
    String departmentName,
    String modelAlias,
    String modelDisplayName
) {
    public UsageLedgerMetadata {
        Objects.requireNonNull(ledger, "ledger");
        username = requireText(username, "username");
        userDisplayName = requireText(userDisplayName, "userDisplayName");
        if ((departmentId == null) != (departmentName == null)) {
            throw new IllegalArgumentException("部门 ID 与名称必须同时存在或同时为空");
        }
        if (departmentId != null && departmentId <= 0) {
            throw new IllegalArgumentException("departmentId 必须为正数");
        }
        if (departmentName != null) departmentName = requireText(departmentName, "departmentName");
        modelAlias = requireText(modelAlias, "modelAlias");
        modelDisplayName = requireText(modelDisplayName, "modelDisplayName");
    }

    public long id() {
        return ledger.id();
    }

    private static String requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) throw new IllegalArgumentException(name + " 不能为空");
        return value;
    }
}
