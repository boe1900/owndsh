package com.owndsh.enterprise.revision;

import com.owndsh.enterprise.audit.AuditActorType;

import java.util.Objects;

/**
 * BOOTSTRAP revision 变更命令。
 */
public record BootstrapRevisionChange(
    long auditId,
    String tenantId,
    long expectedRevision,
    AuditActorType actorType,
    Long actorId,
    Long deviceId,
    String resourceType,
    String resourceId,
    String requestId,
    String sourceIp,
    byte[] userAgentHash
) {
    public BootstrapRevisionChange {
        requireText(tenantId, "tenantId");
        if (expectedRevision < 0) {
            throw new IllegalArgumentException("expectedRevision 不能为负数");
        }
        Objects.requireNonNull(actorType, "actorType");
        if (actorType == AuditActorType.USER && actorId == null) {
            throw new IllegalArgumentException("USER 变更必须包含 actorId");
        }
        requireText(resourceType, "resourceType");
        requireText(resourceId, "resourceId");
        requireText(requestId, "requestId");
        if (userAgentHash != null && userAgentHash.length != 32) {
            throw new IllegalArgumentException("userAgentHash 必须是 SHA-256");
        }
        userAgentHash = userAgentHash == null ? null : userAgentHash.clone();
    }

    @Override
    public byte[] userAgentHash() {
        return userAgentHash == null ? null : userAgentHash.clone();
    }

    private static void requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) {
            throw new IllegalArgumentException(name + " 不能为空");
        }
    }
}
