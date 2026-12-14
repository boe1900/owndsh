package com.owndsh.enterprise.quota.application;

import com.owndsh.enterprise.quota.domain.QuotaPolicy;
import com.owndsh.enterprise.quota.persistence.QuotaPolicyStore;

import java.util.Comparator;
import java.util.List;
import java.util.Objects;

public final class EffectiveQuotaResolver {
    private final QuotaPolicyStore policies;

    public EffectiveQuotaResolver(QuotaPolicyStore policies) {
        this.policies = Objects.requireNonNull(policies, "policies");
    }

    public List<QuotaPolicy> resolve(String tenantId, long userId) {
        return resolve(tenantId, userId, null);
    }

    public List<QuotaPolicy> resolve(String tenantId, long userId, long modelId) {
        if (modelId <= 0) throw new IllegalArgumentException("modelId 必须为正数");
        return resolve(tenantId, userId, Long.valueOf(modelId));
    }

    private List<QuotaPolicy> resolve(String tenantId, long userId, Long modelId) {
        return policies.findEffective(tenantId, userId, modelId).stream()
            .sorted(Comparator.comparingLong(QuotaPolicy::id))
            .toList();
    }
}
