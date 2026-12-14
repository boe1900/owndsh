package com.owndsh.enterprise.quota.domain;

public enum ReservationState {
    RESERVED,
    SENT,
    SETTLED,
    RELEASED,
    CHARGED_MAX;

    public boolean terminal() {
        return this == SETTLED || this == RELEASED || this == CHARGED_MAX;
    }
}
