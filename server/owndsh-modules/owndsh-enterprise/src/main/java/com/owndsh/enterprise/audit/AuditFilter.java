package com.owndsh.enterprise.audit;

import java.time.Instant;

public record AuditFilter(
    Long actorId,
    AuditAction action,
    String resourceType,
    String resourceId,
    AuditResult result,
    String reasonCode,
    String requestId,
    Instant from,
    Instant to
) {
    public AuditFilter {
        if (actorId != null && actorId <= 0) throw new IllegalArgumentException("actorId 必须为正数");
        if (from != null && to != null && !from.isBefore(to)) {
            throw new IllegalArgumentException("from 必须早于 to");
        }
    }
}
