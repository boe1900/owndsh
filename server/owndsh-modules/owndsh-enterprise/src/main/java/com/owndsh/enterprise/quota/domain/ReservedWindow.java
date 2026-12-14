package com.owndsh.enterprise.quota.domain;

import java.util.Objects;

public record ReservedWindow(long windowId, long policyId, QuotaWindowType windowType, long reservedTokens) {
    public ReservedWindow {
        if (windowId <= 0 || policyId <= 0 || reservedTokens <= 0) {
            throw new IllegalArgumentException("预留窗口字段必须为正数");
        }
        Objects.requireNonNull(windowType, "windowType");
    }
}
