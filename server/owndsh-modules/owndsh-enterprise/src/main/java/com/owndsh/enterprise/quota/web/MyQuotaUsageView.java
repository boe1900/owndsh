package com.owndsh.enterprise.quota.web;

import com.owndsh.enterprise.quota.application.QuotaUsageQueryService;
import com.owndsh.enterprise.quota.domain.QuotaSubjectType;
import com.owndsh.enterprise.quota.domain.QuotaResourceType;

import java.time.Instant;

public record MyQuotaUsageView(
    String policyId,
    String name,
    QuotaSubjectType scope,
    String subjectId,
    QuotaResourceType resourceType,
    String resourceId,
    String resourceName,
    TokenWindow fiveHours,
    TokenWindow daily,
    TokenWindow weekly,
    TokenWindow monthly,
    Rate rpm,
    Concurrency concurrency
) {
    public static MyQuotaUsageView from(QuotaUsageQueryService.PolicyUsage value) {
        return new MyQuotaUsageView(
            Long.toString(value.policy().id()), value.policy().name(), value.policy().subjectType(),
            java.util.Optional.ofNullable(value.userId()).map(String::valueOf).orElse(null),
            value.policy().resourceType(),
            value.policy().resourceId() == null ? null : Long.toString(value.policy().resourceId()),
            value.policy().resourceName(), TokenWindow.from(value.fiveHours()), TokenWindow.from(value.daily()),
            TokenWindow.from(value.weekly()), TokenWindow.from(value.monthly()),
            Rate.from(value.rpm()), Concurrency.from(value.concurrency())
        );
    }

    public record TokenWindow(long limit, long usedTokens, long reservedTokens, Instant resetsAt) {
        static TokenWindow from(QuotaUsageQueryService.WindowUsage value) {
            return value == null ? null : new TokenWindow(
                value.limit(), value.usedTokens(), value.reservedTokens(), value.resetsAt()
            );
        }
    }

    public record Rate(int limit, int current, Instant resetsAt) {
        static Rate from(QuotaUsageQueryService.RateUsage value) {
            return value == null ? null : new Rate(value.limit(), value.current(), value.resetsAt());
        }
    }

    public record Concurrency(int limit, int current) {
        static Concurrency from(QuotaUsageQueryService.ConcurrencyUsage value) {
            return value == null ? null : new Concurrency(value.limit(), value.current());
        }
    }
}
