package com.owndsh.enterprise.plugin.web;

public record PluginPublishRequest(String sourceVersionId, Long packageRevision) {
    public PluginPublishRequest {
        if (sourceVersionId == null || !sourceVersionId.matches("^[1-9][0-9]{0,18}$")
            || Long.parseLong(sourceVersionId) <= 0 || packageRevision == null || packageRevision < 0) {
            throw new IllegalArgumentException("sourceVersionId 和 packageRevision 必须有效");
        }
    }
}
