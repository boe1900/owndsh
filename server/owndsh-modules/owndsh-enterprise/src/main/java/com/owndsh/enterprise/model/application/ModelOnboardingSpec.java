package com.owndsh.enterprise.model.application;

import com.owndsh.enterprise.model.domain.ModelInputModality;
import com.owndsh.enterprise.model.domain.ModelReasoningCompat;
import com.owndsh.enterprise.model.domain.ModelReasoningEfforts;

import java.util.List;

public record ModelOnboardingSpec(
    String modelId,
    String name,
    Integer contextWindow,
    Integer maxTokens,
    List<ModelInputModality> input,
    ModelReasoningEfforts reasoningEfforts,
    ModelReasoningCompat reasoningCompat,
    int sortOrder
) {
    public ManagedModelSpec forConnection(long connectionId) {
        return new ManagedModelSpec(
            connectionId, modelId, name, contextWindow, maxTokens, input,
            reasoningEfforts, reasoningCompat, sortOrder
        );
    }
}
