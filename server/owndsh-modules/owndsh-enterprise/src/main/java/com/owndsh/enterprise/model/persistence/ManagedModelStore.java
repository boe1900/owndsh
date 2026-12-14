package com.owndsh.enterprise.model.persistence;

import com.owndsh.enterprise.model.domain.ManagedModel;
import com.owndsh.enterprise.model.domain.ModelStatus;

import java.util.List;
import java.util.Optional;

public interface ManagedModelStore {
    List<ManagedModel> list(String tenantId, long afterId, int limit);

    Optional<ManagedModel> find(String tenantId, long modelId);

    void insert(ManagedModel model);

    boolean update(ManagedModel model, long expectedRevision);

    boolean updateStatus(String tenantId, long modelId, ModelStatus status, long expectedRevision);

    long countByConnection(String tenantId, long connectionId);

    ManagedModelDeleteBlockers deleteBlockers(String tenantId, long modelId);

    boolean delete(String tenantId, long modelId, long expectedRevision);
}
