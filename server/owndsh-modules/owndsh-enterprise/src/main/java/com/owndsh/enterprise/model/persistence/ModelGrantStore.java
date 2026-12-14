package com.owndsh.enterprise.model.persistence;

import com.owndsh.enterprise.model.domain.GrantSubjectType;
import com.owndsh.enterprise.model.domain.GrantResourceType;
import com.owndsh.enterprise.model.domain.GrantedModel;
import com.owndsh.enterprise.model.domain.ModelGrant;

import java.util.List;
import java.util.Optional;

public interface ModelGrantStore {
    List<ModelGrant> list(String tenantId, long afterId, int limit);

    Optional<ModelGrant> find(String tenantId, long grantId);

    void insert(ModelGrant grant);

    boolean update(ModelGrant grant, long expectedRevision);

    boolean delete(String tenantId, long grantId, long expectedRevision);

    boolean subjectExists(String tenantId, GrantSubjectType subjectType, Long subjectId);

    String subjectName(String tenantId, GrantSubjectType subjectType, Long subjectId);

    boolean resourceExists(String tenantId, GrantResourceType resourceType, long resourceId);

    String resourceName(String tenantId, GrantResourceType resourceType, long resourceId);

    List<GrantedModel> findEffectiveCandidates(String tenantId, long userId);
}
