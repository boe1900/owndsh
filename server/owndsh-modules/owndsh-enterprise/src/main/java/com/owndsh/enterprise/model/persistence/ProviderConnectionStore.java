package com.owndsh.enterprise.model.persistence;

import com.owndsh.enterprise.model.domain.ModelStatus;
import com.owndsh.enterprise.model.domain.ProviderConnection;
import java.util.List;
import java.util.Optional;

public interface ProviderConnectionStore {
    List<ProviderConnection> list(String tenantId, long providerId, long afterId, int limit);
    Optional<ProviderConnection> find(String tenantId, long connectionId);
    void insert(ProviderConnection connection);
    boolean update(ProviderConnection connection, long expectedRevision);
    boolean updateStatus(String tenantId, long connectionId, ModelStatus status, long expectedRevision);

    long countByProvider(String tenantId, long providerId);

    boolean delete(String tenantId, long connectionId, long expectedRevision);
}
