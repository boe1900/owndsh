package com.owndsh.enterprise.auth.application;

import java.util.Objects;

/**
 * 身份配置变更上下文。
 */
public record IdentityMutationContext(
    String tenantId,
    long actorId,
    String requestId,
    String sourceIp,
    byte[] userAgentHash
) {
    public IdentityMutationContext {
        tenantId = requireText(tenantId, "tenantId");
        if (actorId <= 0) throw new IllegalArgumentException("actorId 必须为正数");
        requestId = requireText(requestId, "requestId");
        if (userAgentHash != null && userAgentHash.length != 32) {
            throw new IllegalArgumentException("userAgentHash 必须是 SHA-256");
        }
        userAgentHash = userAgentHash == null ? null : userAgentHash.clone();
    }

    @Override
    public byte[] userAgentHash() {
        return userAgentHash == null ? null : userAgentHash.clone();
    }

    private static String requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) throw new IllegalArgumentException(name + " 不能为空");
        return value;
    }
}
