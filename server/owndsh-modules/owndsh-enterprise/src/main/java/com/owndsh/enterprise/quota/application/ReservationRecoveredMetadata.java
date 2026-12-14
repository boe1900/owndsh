package com.owndsh.enterprise.quota.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;
import com.owndsh.enterprise.quota.domain.ReservationState;

public record ReservationRecoveredMetadata(
    ReservationState previousState,
    ReservationState recoveredState
) implements AuditMetadata {
    public ReservationRecoveredMetadata {
        boolean valid = previousState == ReservationState.RESERVED && recoveredState == ReservationState.RELEASED
            || previousState == ReservationState.SENT
                && (recoveredState == ReservationState.CHARGED_MAX || recoveredState == ReservationState.SETTLED);
        if (!valid) throw new IllegalArgumentException("reservation 恢复状态非法");
    }

    @Override
    public AuditAction action() {
        return AuditAction.RESERVATION_RECOVERED;
    }
}
