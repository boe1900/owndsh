package com.owndsh.enterprise.auth.domain;

import java.time.Instant;
import java.util.List;
import java.util.Objects;

/**
 * 外部身份到平台用户绑定。
 */
public record ExternalIdentity(
    long id,
    String tenantId,
    long sourceId,
    long userId,
    String issuer,
    String externalSubject,
    List<String> lastGroups,
    Instant lastLoginAt
) {
    public ExternalIdentity {
        if (id <= 0 || sourceId <= 0 || userId <= 0) {
            throw new IllegalArgumentException("身份绑定 ID 必须为正数");
        }
        Objects.requireNonNull(tenantId, "tenantId");
        Objects.requireNonNull(issuer, "issuer");
        Objects.requireNonNull(externalSubject, "externalSubject");
        if (tenantId.isBlank() || externalSubject.isBlank()) {
            throw new IllegalArgumentException("身份绑定字段不能为空");
        }
        lastGroups = List.copyOf(Objects.requireNonNull(lastGroups, "lastGroups"));
    }
}
