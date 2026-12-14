package com.owndsh.enterprise.auth.web;

import com.owndsh.enterprise.auth.domain.ExternalIdentitySummary;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;

import java.time.Instant;

public record ExternalIdentitySummaryView(
    String sourceId,
    String sourceName,
    IdentitySourceType sourceType,
    String externalSubject,
    Instant lastLoginAt
) {
    public static ExternalIdentitySummaryView from(ExternalIdentitySummary summary) {
        return new ExternalIdentitySummaryView(
            Long.toString(summary.sourceId()),
            summary.sourceName(),
            summary.sourceType(),
            summary.externalSubject(),
            summary.lastLoginAt()
        );
    }
}
