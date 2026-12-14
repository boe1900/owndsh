package com.owndsh.enterprise.model.domain;

import java.util.List;
import java.util.Objects;

public record ManagedModel(
    long id,
    String tenantId,
    long connectionId,
    long providerId,
    String providerName,
    String alias,
    String name,
    String modelId,
    Integer contextWindow,
    Integer maxTokens,
    List<ModelInputModality> input,
    ModelReasoningEfforts reasoningEfforts,
    ModelReasoningCompat reasoningCompat,
    int sortOrder,
    ModelStatus status,
    long revision
) {
    public ManagedModel(long id, String tenantId, long providerId, String providerName, String alias, String name, String modelId, Integer contextWindow, Integer maxTokens, ModelReasoningEfforts reasoningEfforts, ModelReasoningCompat reasoningCompat, int sortOrder, ModelStatus status, long revision) {
        this(id, tenantId, providerId, providerId, providerName, alias, name, modelId, contextWindow, maxTokens, List.of(ModelInputModality.TEXT), reasoningEfforts, reasoningCompat, sortOrder, status, revision);
    }


    public ManagedModel {
        if (id <= 0 || connectionId <= 0 || providerId <= 0) throw new IllegalArgumentException("model/connection/provider id 必须为正数");
        tenantId = requireText(tenantId, "tenantId", 20);
        providerName = requireText(providerName, "providerName", 120);
        alias = requireText(alias, "alias", 120);
        name = optionalText(name, "name", 120);
        modelId = requireText(modelId, "modelId", 255);
        input = input == null || input.isEmpty() ? List.of(ModelInputModality.TEXT) : List.copyOf(input);
        if (input.stream().anyMatch(Objects::isNull) || input.stream().distinct().count() != input.size()) throw new IllegalArgumentException("模型输入模态非法");
        if (contextWindow != null && contextWindow <= 0 || maxTokens != null && maxTokens <= 0 || sortOrder < 0) throw new IllegalArgumentException("模型窗口、输出或排序非法");
        Objects.requireNonNull(status, "status");
        if (revision < 0) throw new IllegalArgumentException("revision 不能为负数");
    }

    public String resolvedName() { return name == null ? modelId : name; }

    private static String requireText(String value, String name, int maximum) { Objects.requireNonNull(value, name); if (value.isBlank() || value.length() > maximum) throw new IllegalArgumentException(name + " 非法"); return value; }
    private static String optionalText(String value, String name, int maximum) { return value == null ? null : requireText(value, name, maximum); }
}
