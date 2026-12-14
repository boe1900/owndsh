package com.owndsh.enterprise.quota.web;

import com.owndsh.enterprise.quota.domain.QuotaPolicy;
import com.owndsh.enterprise.quota.domain.QuotaPolicyType;
import com.owndsh.enterprise.quota.domain.QuotaStatus;
import com.owndsh.enterprise.quota.domain.QuotaResourceType;
import com.owndsh.enterprise.quota.domain.QuotaSubjectType;

public record QuotaPolicyView(
    String id,
    String name,
    QuotaPolicyType policyType,
    QuotaSubjectType subjectType,
    java.util.List<SubjectView> subjects,
    QuotaResourceType resourceType,
    String resourceId,
    String resourceName,
    Long fiveHourTokenLimit,
    Long dailyTokenLimit,
    Long weeklyTokenLimit,
    Long monthlyTokenLimit,
    Integer rpm,
    Integer concurrency,
    QuotaStatus status,
    long revision
) {
    public static QuotaPolicyView from(QuotaPolicy value) {
        return new QuotaPolicyView(
            Long.toString(value.id()), value.name(), value.policyType(), value.subjectType(),
            value.subjects().stream().map(subject -> new SubjectView(
                Long.toString(subject.subjectId()), subject.subjectName())).toList(),
            value.resourceType(), value.resourceId() == null ? null : Long.toString(value.resourceId()),
            value.resourceName(), value.fiveHourTokenLimit(), value.dailyTokenLimit(), value.weeklyTokenLimit(),
            value.monthlyTokenLimit(), value.rpm(), value.concurrency(), value.status(), value.revision()
        );
    }

    public record SubjectView(String subjectId, String subjectName) {
    }
}
