package com.owndsh.enterprise.quota.persistence;

import com.owndsh.enterprise.quota.domain.QuotaPolicy;
import com.owndsh.enterprise.quota.domain.QuotaStatus;
import com.owndsh.enterprise.quota.domain.QuotaSubjectType;

import java.util.List;
import java.util.Optional;

public interface QuotaPolicyStore {
    List<QuotaPolicy> list(String tenantId, long afterId, int limit);

    Optional<QuotaPolicy> find(String tenantId, long id);

    List<QuotaPolicy> findEffective(String tenantId, long userId, Long modelId);

    boolean subjectExists(String tenantId, QuotaSubjectType type, Long subjectId);

    String subjectName(String tenantId, QuotaSubjectType type, Long subjectId);

    boolean resourceExists(String tenantId, com.owndsh.enterprise.quota.domain.QuotaResourceType type, Long resourceId);

    void insert(QuotaPolicy policy);

    boolean update(QuotaPolicy policy, long expectedRevision);

    boolean setStatus(String tenantId, long id, long expectedRevision, QuotaStatus status);

    long windowCount(String tenantId, long id);

    boolean delete(String tenantId, long id, long expectedRevision);
}
