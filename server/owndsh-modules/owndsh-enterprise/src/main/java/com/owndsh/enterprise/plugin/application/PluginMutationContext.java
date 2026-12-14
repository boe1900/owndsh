package com.owndsh.enterprise.plugin.application;

import java.util.Objects;

public record PluginMutationContext(
    String tenantId,
    long actorId,
    String requestId,
    String sourceIp,
    byte[] userAgentHash
) {
    public PluginMutationContext {
        Objects.requireNonNull(tenantId, "tenantId");
        Objects.requireNonNull(requestId, "requestId");
        if (tenantId.isBlank() || requestId.isBlank() || actorId <= 0) {
            throw new IllegalArgumentException("插件管理上下文非法");
        }
        if (userAgentHash != null && userAgentHash.length != 32) throw new IllegalArgumentException("userAgentHash 非法");
        userAgentHash = userAgentHash == null ? null : userAgentHash.clone();
    }

    @Override
    public byte[] userAgentHash() {
        return userAgentHash == null ? null : userAgentHash.clone();
    }
}
