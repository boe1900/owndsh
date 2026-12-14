package com.owndsh.enterprise.auth.domain;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

public record RefreshSession(
    long id,
    long familyId,
    String tenantId,
    long userId,
    PlatformClient client,
    UUID installationId,
    Status status,
    Instant expiresAt,
    RevocationReason revocationReason
) {
    public RefreshSession {
        if (id <= 0 || familyId <= 0 || userId <= 0) {
            throw new IllegalArgumentException("Refresh Session ID 必须为正数");
        }
        if (tenantId == null || tenantId.isBlank()) throw new IllegalArgumentException("tenantId 不能为空");
        Objects.requireNonNull(client, "client");
        Objects.requireNonNull(installationId, "installationId");
        Objects.requireNonNull(status, "status");
        Objects.requireNonNull(expiresAt, "expiresAt");
        if ((status == Status.REVOKED) != (revocationReason != null)) {
            throw new IllegalArgumentException("Refresh Session 撤销状态非法");
        }
    }

    public enum Status {
        ACTIVE,
        ROTATED,
        REVOKED
    }

    public enum RevocationReason {
        LOGOUT,
        DEVICE_REVOKED,
        USER_REVOKED,
        REPLACED,
        REPLAYED,
        EXPIRED
    }
}
