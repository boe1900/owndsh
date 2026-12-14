package com.owndsh.enterprise.mcp.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

public record McpChangeMetadata(
    Operation operation, long revision, long bootstrapRevision, String subjectType, Long subjectId
) implements AuditMetadata {
    public enum Operation { SERVER_CREATE, SERVER_UPDATE, SERVER_ENABLE, SERVER_DISABLE, GRANT_CREATE, GRANT_UPDATE, GRANT_DELETE }
    public McpChangeMetadata {
        if (operation == null || revision < 0 || bootstrapRevision < 0 || (subjectType == null && subjectId != null)) {
            throw new IllegalArgumentException("MCP 审计 metadata 非法");
        }
    }
    @Override public AuditAction action() { return AuditAction.CONFIG_CHANGED; }
}
