package com.owndsh.enterprise.quota.web;

import com.owndsh.enterprise.quota.application.QuotaUsageQueryService;
import com.owndsh.enterprise.quota.domain.QuotaWindowType;

import java.time.Instant;

public record QuotaWindowView(
    String policyId,
    QuotaWindowType windowType,
    Instant windowStart,
    Instant resetsAt,
    long limit,
    long usedTokens,
    long reservedTokens
) {
    public static QuotaWindowView from(QuotaUsageQueryService.WindowUsage value) {
        return new QuotaWindowView(
            Long.toString(value.policyId()), value.type(), value.start(), value.resetsAt(), value.limit(),
            value.usedTokens(), value.reservedTokens()
        );
    }
}
