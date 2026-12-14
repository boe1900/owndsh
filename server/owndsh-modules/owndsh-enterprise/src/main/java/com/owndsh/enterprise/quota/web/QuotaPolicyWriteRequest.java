package com.owndsh.enterprise.quota.web;

import com.owndsh.enterprise.quota.application.QuotaPolicySpec;
import com.owndsh.enterprise.quota.domain.QuotaStatus;
import com.owndsh.enterprise.quota.domain.QuotaPolicyType;
import com.owndsh.enterprise.quota.domain.QuotaResourceType;
import com.owndsh.enterprise.quota.domain.QuotaSubjectType;

public record QuotaPolicyWriteRequest(
    String name,
    QuotaPolicyType policyType,
    QuotaSubjectType subjectType,
    java.util.List<Long> subjectIds,
    QuotaResourceType resourceType,
    Long resourceId,
    Long fiveHourTokenLimit,
    Long dailyTokenLimit,
    Long weeklyTokenLimit,
    Long monthlyTokenLimit,
    Integer rpm,
    Integer concurrency,
    QuotaStatus status
) {
    public QuotaPolicySpec spec() {
        return new QuotaPolicySpec(
            name, policyType, subjectType, subjectIds, resourceType, resourceId, fiveHourTokenLimit, dailyTokenLimit,
            weeklyTokenLimit, monthlyTokenLimit, rpm, concurrency, status
        );
    }
}
