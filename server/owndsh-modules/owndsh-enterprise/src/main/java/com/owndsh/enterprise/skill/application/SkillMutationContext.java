package com.owndsh.enterprise.skill.application;

import java.util.Objects;

public record SkillMutationContext(
    String tenantId,
    long actorId,
    String requestId,
    String sourceIp,
    byte[] userAgentHash
) {
    public SkillMutationContext {
        if (tenantId == null || tenantId.isBlank() || tenantId.length() > 20 || actorId <= 0) {
            throw new IllegalArgumentException("skill mutation context 非法");
        }
        Objects.requireNonNull(requestId, "requestId");
        Objects.requireNonNull(userAgentHash, "userAgentHash");
        userAgentHash = userAgentHash.clone();
    }

    @Override
    public byte[] userAgentHash() {
        return userAgentHash.clone();
    }
}
