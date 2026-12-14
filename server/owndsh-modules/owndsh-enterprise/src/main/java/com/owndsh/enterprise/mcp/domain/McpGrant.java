package com.owndsh.enterprise.mcp.domain;

import java.time.Instant;

public record McpGrant(
    long id, String tenantId, long serverId, SubjectType subjectType, Long subjectId,
    Status status, long revision, long createdBy, Instant createdAt, Instant updatedAt
) {
    public McpGrant {
        if (id <= 0 || serverId <= 0 || createdBy <= 0 || revision < 0
            || tenantId == null || tenantId.isBlank() || subjectType == null || status == null
            || createdAt == null || updatedAt == null) {
            throw new IllegalArgumentException("MCP grant 非法");
        }
        if (subjectType == SubjectType.ALL ? subjectId != null : subjectId == null || subjectId <= 0) {
            throw new IllegalArgumentException("MCP subject 非法");
        }
    }
    public enum SubjectType { ALL, USER, GROUP }
    public enum Status { ACTIVE, DISABLED }
}
