package com.owndsh.enterprise.plugin.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

import java.util.Objects;

public record PluginAuditMetadata(
    Operation operation,
    long resourceRevision,
    long bootstrapRevision,
    int itemCount,
    boolean required
) implements AuditMetadata {
    public PluginAuditMetadata {
        Objects.requireNonNull(operation, "operation");
        if (resourceRevision < 0 || bootstrapRevision < 0 || itemCount < 0 || itemCount > 500) {
            throw new IllegalArgumentException("插件审计 metadata 非法");
        }
    }

    public enum Operation { REGISTER, PUBLISH, RETIRE, DELETE, ASSIGN }

    @Override
    public AuditAction action() {
        return switch (operation) {
            case REGISTER -> AuditAction.PLUGIN_REGISTERED;
            case PUBLISH, RETIRE -> AuditAction.PLUGIN_PUBLISHED;
            case DELETE -> AuditAction.PLUGIN_DELETED;
            case ASSIGN -> AuditAction.PLUGIN_ASSIGNED;
        };
    }
}
