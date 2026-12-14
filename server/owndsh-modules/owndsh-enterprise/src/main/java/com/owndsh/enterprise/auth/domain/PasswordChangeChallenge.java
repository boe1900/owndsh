package com.owndsh.enterprise.auth.domain;

import java.time.Instant;
import java.util.Objects;

public record PasswordChangeChallenge(
    String transactionId,
    String tenantId,
    long sourceId,
    long userId,
    String username,
    Instant createdAt
) {
    public PasswordChangeChallenge {
        requireText(transactionId, "transactionId");
        requireText(tenantId, "tenantId");
        if (sourceId <= 0) throw new IllegalArgumentException("sourceId 必须为正数");
        if (userId <= 0) throw new IllegalArgumentException("userId 必须为正数");
        requireText(username, "username");
        Objects.requireNonNull(createdAt, "createdAt");
    }

    private static void requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) throw new IllegalArgumentException(name + " 不能为空");
    }
}
