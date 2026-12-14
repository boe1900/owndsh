package com.owndsh.enterprise.model.application;

import com.owndsh.enterprise.model.domain.GrantedModel;
import com.owndsh.enterprise.model.domain.ModelReasoningCompat;
import com.owndsh.enterprise.model.domain.ModelReasoningEfforts;
import com.owndsh.enterprise.model.domain.ProviderApiProtocol;
import com.owndsh.enterprise.model.persistence.ModelGrantStore;

import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

public final class EffectiveModelResolver {
    private static final Comparator<GrantedModel> MODEL_ORDER = Comparator
        .comparingInt(GrantedModel::sortOrder)
        .thenComparingLong(GrantedModel::modelId);

    private final ModelGrantStore grants;

    public EffectiveModelResolver(ModelGrantStore grants) {
        this.grants = Objects.requireNonNull(grants, "grants");
    }

    public List<EffectiveModel> resolve(String tenantId, long userId) {
        List<GrantedModel> candidates = grants.findEffectiveCandidates(tenantId, userId);
        Map<Long, GrantedModel> distinct = new LinkedHashMap<>();
        candidates.stream().sorted(MODEL_ORDER).forEach(value -> distinct.putIfAbsent(value.modelId(), value));
        Long defaultId = distinct.isEmpty() ? null : distinct.values().iterator().next().modelId();
        Long selectedDefaultId = defaultId;
        return distinct.values().stream()
            .map(value -> new EffectiveModel(
                value.modelId(), value.alias(), value.name(), value.contextWindow(), value.maxTokens(), value.input(), value.sortOrder(),
                value.apiProtocol(), value.reasoningEfforts(), value.reasoningCompat(),
                Objects.equals(value.modelId(), selectedDefaultId)
            ))
            .toList();
    }

    public record EffectiveModel(
        long id,
        String alias,
        String name,
        Integer contextWindow,
        Integer maxTokens,
        java.util.List<com.owndsh.enterprise.model.domain.ModelInputModality> input,
        int sortOrder,
        ProviderApiProtocol apiProtocol,
        ModelReasoningEfforts reasoningEfforts,
        ModelReasoningCompat reasoningCompat,
        boolean isDefault
    ) {
    }
}
