package com.owndsh.enterprise.model.web;

import java.util.List;

public record ModelSetWriteRequest(String name, String description, List<String> modelIds) {
    public List<Long> parsedModelIds() {
        if (modelIds == null) throw new IllegalArgumentException("modelIds 不能为空");
        return modelIds.stream().map(ModelSetWriteRequest::parseId).toList();
    }

    private static long parseId(String value) {
        try {
            long id = Long.parseLong(value);
            if (id <= 0) throw new NumberFormatException("non-positive");
            return id;
        } catch (NumberFormatException exception) {
            throw new IllegalArgumentException("modelId 非法", exception);
        }
    }
}
