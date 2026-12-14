package com.owndsh.enterprise.model.web;

import com.owndsh.enterprise.model.domain.ModelSet;

import java.util.List;

public record ModelSetView(String id, String name, String description, List<String> modelIds, int modelCount, long revision) {
    public static ModelSetView from(ModelSet value) {
        List<String> modelIds = value.modelIds().stream().map(String::valueOf).toList();
        return new ModelSetView(Long.toString(value.id()), value.name(), value.description(), modelIds, modelIds.size(), value.revision());
    }
}
