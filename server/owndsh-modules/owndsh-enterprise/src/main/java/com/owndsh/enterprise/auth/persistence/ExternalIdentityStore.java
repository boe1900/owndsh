package com.owndsh.enterprise.auth.persistence;

import com.owndsh.enterprise.auth.domain.ExternalIdentity;
import com.owndsh.enterprise.auth.domain.ExternalIdentitySummary;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/**
 * 外部身份绑定存储端口。
 */
public interface ExternalIdentityStore {
    Optional<ExternalIdentity> findBySubject(long sourceId, String issuer, String externalSubject);

    Optional<ExternalIdentity> findBySourceAndUser(long sourceId, long userId);

    List<ExternalIdentitySummary> findSummariesByUser(String tenantId, long userId);

    void insert(ExternalIdentity identity);

    void touch(long identityId, List<String> groups, Instant loginAt);
}
