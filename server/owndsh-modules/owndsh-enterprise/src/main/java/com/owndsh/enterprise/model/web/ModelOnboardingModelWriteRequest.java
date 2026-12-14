package com.owndsh.enterprise.model.web;

import com.owndsh.enterprise.model.application.ModelOnboardingSpec;
import com.owndsh.enterprise.model.domain.ModelInputModality;
import tools.jackson.databind.JsonNode;

import java.util.List;

public record ModelOnboardingModelWriteRequest(
    String modelId,
    String name,
    Integer contextWindow,
    Integer maxTokens,
    List<String> input,
    JsonNode reasoningEfforts,
    JsonNode compat,
    int sortOrder
) {
    public ModelOnboardingSpec spec() {
        return new ModelOnboardingSpec(
            modelId,
            name,
            contextWindow,
            maxTokens,
            input == null ? null : input.stream().map(value -> ModelInputModality.valueOf(value.toUpperCase())).toList(),
            com.owndsh.enterprise.model.domain.ModelReasoningEfforts.fromJson(reasoningEfforts),
            com.owndsh.enterprise.model.domain.ModelReasoningCompat.fromJson(compat),
            sortOrder
        );
    }
}
