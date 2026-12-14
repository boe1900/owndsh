package com.owndsh.enterprise.auth.persistence;

import com.owndsh.enterprise.auth.domain.ExternalGroupMapping;

import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * 外部组映射存储端口。
 */
public interface ExternalGroupMappingStore {
    List<ExternalGroupMapping> list(String tenantId, long sourceId, long afterId, int limit);

    Optional<ExternalGroupMapping> find(String tenantId, long mappingId);

    void insert(ExternalGroupMapping mapping);

    boolean delete(String tenantId, long mappingId, long expectedRevision);

    boolean accessGroupExists(String tenantId, long accessGroupId);

    Map<String, Long> findAccessGroups(long sourceId, Collection<String> externalGroups);

    boolean replaceSourceMemberships(long sourceId, long userId, Collection<Long> accessGroupIds);

    void rebuildSourceMemberships(long sourceId);
}
