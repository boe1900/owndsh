package com.owndsh.enterprise.model.gateway;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

import java.util.Objects;
import java.util.UUID;

public record GatewayAcceptedMetadata(long modelId, UUID reservationId, long estimatedTokens)
    implements AuditMetadata {
    public GatewayAcceptedMetadata {
        if (modelId <= 0 || estimatedTokens <= 0) throw new IllegalArgumentException("accepted metadata 数值非法");
        Objects.requireNonNull(reservationId, "reservationId");
    }

    @Override
    public AuditAction action() {
        return AuditAction.MODEL_REQUEST_ACCEPTED;
    }
}
