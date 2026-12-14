package com.owndsh.enterprise.quota.persistence;

import com.owndsh.enterprise.quota.domain.ReservationState;
import com.owndsh.enterprise.quota.domain.UsageReservation;
import com.owndsh.enterprise.quota.application.UsageTokens;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface UsageReservationStore {
    void insert(UsageReservation reservation);

    Optional<UsageReservation> findByUserAndIdempotency(long userId, UUID idempotencyKey);

    Optional<UsageReservation> find(UUID id);

    UsageReservation lock(UUID id);

    boolean transition(UUID id, ReservationState expected, ReservationState target, Instant expiresAt);

    List<UsageReservation> lockExpired(Instant before, int limit);

    void saveUsage(UUID id, UsageTokens tokens, String upstreamRequestId);

    Optional<ObservedUsage> findUsage(UUID id);

    record ObservedUsage(UsageTokens tokens, String upstreamRequestId) {}
}
