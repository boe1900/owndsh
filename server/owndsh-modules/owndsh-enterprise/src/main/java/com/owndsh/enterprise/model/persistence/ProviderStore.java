package com.owndsh.enterprise.model.persistence;

import com.owndsh.enterprise.model.domain.ModelProvider;
import com.owndsh.enterprise.model.domain.ModelStatus;
import java.util.List;
import java.util.Optional;

public interface ProviderStore {
    List<ModelProvider> list(String tenantId, long afterId, int limit);
    Optional<ModelProvider> find(String tenantId, long providerId);
    void insert(ModelProvider provider);
    boolean update(ModelProvider provider, long expectedRevision);
    boolean updateStatus(String tenantId, long providerId, ModelStatus status, long expectedRevision);

    boolean delete(String tenantId, long providerId, long expectedRevision);
}
