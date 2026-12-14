package com.owndsh.enterprise.common.api;

import java.time.Instant;
import java.util.Objects;

public record QuotaExceededDetails(String policyId, Instant resetsAt) {
    public QuotaExceededDetails {
        Objects.requireNonNull(policyId, "policyId");
        Objects.requireNonNull(resetsAt, "resetsAt");
        if (!policyId.matches("^[1-9][0-9]{0,18}$")) throw new IllegalArgumentException("policyId 非法");
    }
}
