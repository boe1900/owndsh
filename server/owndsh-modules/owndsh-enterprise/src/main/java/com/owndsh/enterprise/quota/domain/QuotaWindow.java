package com.owndsh.enterprise.quota.domain;

import java.time.Instant;
import java.util.Objects;

public record QuotaWindow(
    long id,
    String tenantId,
    long policyId,
    long userId,
    QuotaWindowType type,
    Instant start,
    long usedTokens,
    long reservedTokens,
    long revision
) {
    public QuotaWindow {
        if (id <= 0 || policyId <= 0 || userId < 0) throw new IllegalArgumentException("窗口 ID 或用户非法");
        Objects.requireNonNull(tenantId, "tenantId");
        Objects.requireNonNull(type, "type");
        Objects.requireNonNull(start, "start");
        if (usedTokens < 0 || reservedTokens < 0 || revision < 0) {
            throw new IllegalArgumentException("窗口计数不能为负数");
        }
    }
}
