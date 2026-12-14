package com.owndsh.enterprise.quota.application;

import org.springframework.scheduling.annotation.Scheduled;

import java.util.Objects;

public final class QuotaRecoveryJob {
    private final QuotaReservationService reservations;

    public QuotaRecoveryJob(QuotaReservationService reservations) {
        this.reservations = Objects.requireNonNull(reservations, "reservations");
    }

    @Scheduled(fixedDelayString = "${enterprise.quota.recovery-interval-ms:60000}")
    public void recover() {
        reservations.recoverExpired(100);
    }
}
