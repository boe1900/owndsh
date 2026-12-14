package com.owndsh.enterprise.plugin.web;

import com.owndsh.enterprise.plugin.application.PluginCatalogService;
import com.owndsh.enterprise.plugin.domain.PluginAssignment;

import java.util.List;
import java.util.Objects;

public record PluginAssignmentBatchRequest(List<Item> items) {
    public PluginAssignmentBatchRequest {
        items = List.copyOf(Objects.requireNonNull(items, "items"));
        if (items.size() > 200) throw new IllegalArgumentException("items 不能超过 200 条");
    }

    public List<PluginCatalogService.AssignmentSpec> specs() {
        return items.stream().map(Item::spec).toList();
    }

    public record Item(
        String pluginVersionId,
        PluginAssignment.SubjectType subjectType,
        String subjectId,
        PluginAssignment.DesiredState desiredState,
        boolean required
    ) {
        PluginCatalogService.AssignmentSpec spec() {
            return new PluginCatalogService.AssignmentSpec(
                parseId(pluginVersionId, "pluginVersionId"), subjectType,
                subjectId == null ? null : parseId(subjectId, "subjectId"), desiredState, required
            );
        }

        private static long parseId(String value, String name) {
            try {
                long parsed = Long.parseLong(value);
                if (parsed <= 0) throw new NumberFormatException();
                return parsed;
            } catch (RuntimeException exception) {
                throw new IllegalArgumentException(name + " 非法", exception);
            }
        }
    }
}
