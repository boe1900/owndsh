package com.owndsh.enterprise.quota.domain;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

public record UsageLedger(
    long id,
    String tenantId,
    UUID reservationId,
    long userId,
    long modelId,
    String requestId,
    long inputTokens,
    long outputTokens,
    long cacheTokens,
    long totalTokens,
    long chargedTokens,
    UsageResult result,
    String upstreamRequestId,
    Instant createdAt
) {
    public UsageLedger {
        if (id <= 0 || userId <= 0 || modelId <= 0) throw new IllegalArgumentException("ledger ID 必须为正数");
        Objects.requireNonNull(tenantId, "tenantId");
        Objects.requireNonNull(reservationId, "reservationId");
        Objects.requireNonNull(requestId, "requestId");
        Objects.requireNonNull(result, "result");
        Objects.requireNonNull(createdAt, "createdAt");
        if (inputTokens < 0 || outputTokens < 0 || cacheTokens < 0
            || totalTokens != Math.addExact(Math.addExact(inputTokens, outputTokens), cacheTokens)) {
            throw new IllegalArgumentException("ledger Token 分类与总数不一致");
        }
        if (chargedTokens < 0 || (result == UsageResult.SETTLED && chargedTokens != totalTokens)
            || (result == UsageResult.CHARGED_MAX && totalTokens != 0)) {
            throw new IllegalArgumentException("ledger 实测用量与配额扣额不一致");
        }
    }
}
