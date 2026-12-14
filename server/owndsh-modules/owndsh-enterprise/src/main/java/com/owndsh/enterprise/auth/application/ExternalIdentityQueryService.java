package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.auth.domain.ExternalIdentitySummary;
import com.owndsh.enterprise.auth.persistence.ExternalIdentityStore;

import java.util.List;
import java.util.Objects;

public final class ExternalIdentityQueryService {
    private final ExternalIdentityStore identities;

    public ExternalIdentityQueryService(ExternalIdentityStore identities) {
        this.identities = Objects.requireNonNull(identities, "identities");
    }

    public List<ExternalIdentitySummary> summaries(String tenantId, long userId) {
        if (tenantId == null || tenantId.isBlank() || userId <= 0) {
            throw new IllegalArgumentException("tenantId/userId 非法");
        }
        return identities.findSummariesByUser(tenantId, userId);
    }
}
