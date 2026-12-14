package com.owndsh.enterprise.auth.domain;

import java.time.Instant;
import java.util.Objects;

public record ExternalIdentitySummary(
    long sourceId,
    String sourceName,
    IdentitySourceType sourceType,
    String externalSubject,
    Instant lastLoginAt
) {
    public ExternalIdentitySummary {
        if (sourceId <= 0) throw new IllegalArgumentException("身份源 ID 必须为正数");
        if (Objects.requireNonNull(sourceName, "sourceName").isBlank()) {
            throw new IllegalArgumentException("身份源名称不能为空");
        }
        Objects.requireNonNull(sourceType, "sourceType");
        if (Objects.requireNonNull(externalSubject, "externalSubject").isBlank()) {
            throw new IllegalArgumentException("externalSubject 不能为空");
        }
    }
}
