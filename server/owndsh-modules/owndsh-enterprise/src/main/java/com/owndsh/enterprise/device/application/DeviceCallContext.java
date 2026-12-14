package com.owndsh.enterprise.device.application;

import com.owndsh.enterprise.auth.application.PlatformSession;

import java.util.Objects;

public record DeviceCallContext(
    String tenantId,
    PlatformSession session,
    String requestId,
    String sourceIp,
    byte[] userAgentHash
) {
    public DeviceCallContext {
        Objects.requireNonNull(tenantId, "tenantId");
        Objects.requireNonNull(session, "session");
        Objects.requireNonNull(requestId, "requestId");
        if (tenantId.isBlank() || requestId.isBlank()) throw new IllegalArgumentException("context 字段不能为空");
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
