package com.owndsh.enterprise.auth.application;

import java.util.Objects;

/**
 * 外部身份绑定请求上下文。
 */
public record IdentityLoginContext(
    String tenantId,
    String requestId,
    String sourceIp,
    byte[] userAgentHash
) {
    public IdentityLoginContext {
        Objects.requireNonNull(tenantId, "tenantId");
        Objects.requireNonNull(requestId, "requestId");
        if (tenantId.isBlank() || requestId.isBlank()) {
            throw new IllegalArgumentException("tenantId/requestId 不能为空");
        }
        if (userAgentHash != null && userAgentHash.length != 32) {
            throw new IllegalArgumentException("userAgentHash 必须是 SHA-256");
        }
        userAgentHash = userAgentHash == null ? null : userAgentHash.clone();
    }

    @Override
    public byte[] userAgentHash() {
        return userAgentHash == null ? null : userAgentHash.clone();
    }
}
