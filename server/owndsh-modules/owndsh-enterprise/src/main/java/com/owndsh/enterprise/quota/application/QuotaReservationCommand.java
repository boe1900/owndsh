package com.owndsh.enterprise.quota.application;

import java.util.Objects;
import java.util.UUID;

public record QuotaReservationCommand(
    String tenantId,
    long userId,
    Long departmentId,
    long deviceId,
    long modelId,
    UUID idempotencyKey,
    String requestId,
    long estimatedTokens,
    String sourceIp,
    byte[] userAgentHash
) {
    public QuotaReservationCommand {
        Objects.requireNonNull(tenantId, "tenantId");
        Objects.requireNonNull(idempotencyKey, "idempotencyKey");
        Objects.requireNonNull(requestId, "requestId");
        if (idempotencyKey.version() != 4 || userId <= 0 || deviceId <= 0 || modelId <= 0 || estimatedTokens <= 0) {
            throw new IllegalArgumentException("reservation command 非法");
        }
        if (userAgentHash != null && userAgentHash.length != 32) {
            throw new IllegalArgumentException("userAgentHash 必须是 SHA-256");
        }
        userAgentHash = userAgentHash == null ? null : userAgentHash.clone();
    }

    @Override
    public byte[] userAgentHash() {
        return userAgentHash == null ? null : userAgentHash.clone();
    }
}
