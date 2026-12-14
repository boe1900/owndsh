package com.owndsh.enterprise.model.domain;

import java.util.List;
import java.util.Objects;

public record ModelSet(long id, String tenantId, String name, String description, List<Long> modelIds, long revision) {
    public ModelSet {
        if (id <= 0) throw new IllegalArgumentException("id 必须为正数");
        tenantId = requireText(tenantId, "tenantId", 20);
        name = requireText(name, "name", 120);
        description = normalizeText(description, "description", 500);
        modelIds = List.copyOf(Objects.requireNonNull(modelIds, "modelIds"));
        if (modelIds.size() > 200 || modelIds.stream().anyMatch(value -> value == null || value <= 0)
            || modelIds.stream().distinct().count() != modelIds.size()) {
            throw new IllegalArgumentException("modelIds 非法");
        }
        if (revision < 0) throw new IllegalArgumentException("revision 不能为负数");
    }

    private static String requireText(String value, String field, int maximum) {
        Objects.requireNonNull(value, field);
        String normalized = value.trim();
        if (normalized.isEmpty() || normalized.length() > maximum) {
            throw new IllegalArgumentException(field + " 非法");
        }
        return normalized;
    }

    private static String normalizeText(String value, String field, int maximum) {
        String normalized = value == null ? "" : value.trim();
        if (normalized.length() > maximum) throw new IllegalArgumentException(field + " 非法");
        return normalized;
    }
}
