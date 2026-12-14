package com.owndsh.enterprise.model.gateway;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;

import java.util.Objects;
import java.util.UUID;

public record GatewayFinishedMetadata(
    long modelId,
    UUID reservationId,
    Outcome outcome,
    long chargedTokens,
    long durationMs,
    Failure failure
) implements AuditMetadata {
    public GatewayFinishedMetadata {
        if (modelId <= 0 || chargedTokens < 0 || durationMs < 0) {
            throw new IllegalArgumentException("finished metadata 数值非法");
        }
        Objects.requireNonNull(reservationId, "reservationId");
        Objects.requireNonNull(outcome, "outcome");
        Objects.requireNonNull(failure, "failure");
        if (outcome != Outcome.SETTLED && failure == Failure.NONE) {
            throw new IllegalArgumentException("未实测结算必须声明原因");
        }
    }

    public enum Outcome {
        SETTLED,
        RELEASED,
        CHARGED_MAX
    }

    public enum Failure {
        NONE,
        USAGE_MISSING,
        CLIENT_CANCELLED,
        UPSTREAM_AUTH_FAILED,
        UPSTREAM_INVALID_RESPONSE,
        UPSTREAM_UNAVAILABLE,
        UPSTREAM_TIMEOUT,
        PLATFORM_FAILURE
    }

    @Override
    public AuditAction action() {
        return AuditAction.MODEL_REQUEST_FINISHED;
    }
}
