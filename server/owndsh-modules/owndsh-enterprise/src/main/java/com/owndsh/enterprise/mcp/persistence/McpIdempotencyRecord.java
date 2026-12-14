package com.owndsh.enterprise.mcp.persistence;

import java.util.List;
import java.util.UUID;

public record McpIdempotencyRecord(
    String tenantId,
    String endpoint,
    UUID key,
    String requestSha256,
    List<Long> resourceIds
) {
    public boolean completed() {
        return resourceIds != null;
    }
}
