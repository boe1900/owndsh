package com.owndsh.enterprise.auth.web;

import com.owndsh.enterprise.auth.application.IdentityMutationContext;

import java.util.Objects;

/**
 * 当前企业管理员请求上下文。
 */
public record EnterpriseRequestContext(
    String tenantId,
    long actorId,
    String requestId,
    String sourceIp,
    byte[] userAgentHash
) {
    public EnterpriseRequestContext {
        tenantId = requireText(tenantId, "tenantId");
        requestId = requireText(requestId, "requestId");
        if (actorId <= 0) throw new IllegalArgumentException("actorId 必须为正数");
        if (userAgentHash != null && userAgentHash.length != 32) {
            throw new IllegalArgumentException("userAgentHash 必须是 SHA-256");
        }
        userAgentHash = userAgentHash == null ? null : userAgentHash.clone();
    }

    @Override
    public byte[] userAgentHash() {
        return userAgentHash == null ? null : userAgentHash.clone();
    }

    public IdentityMutationContext mutation() {
        return new IdentityMutationContext(tenantId, actorId, requestId, sourceIp, userAgentHash);
    }

    private static String requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) throw new IllegalArgumentException(name + " 不能为空");
        return value;
    }
}
