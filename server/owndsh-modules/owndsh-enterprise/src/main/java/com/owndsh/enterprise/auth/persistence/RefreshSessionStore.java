package com.owndsh.enterprise.auth.persistence;

import com.owndsh.enterprise.auth.domain.PlatformClient;
import com.owndsh.enterprise.auth.domain.RefreshSession;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

public interface RefreshSessionStore {
    Optional<RefreshSession> lockByTokenHash(byte[] tokenHash);

    void insertInitial(RefreshSession session, byte[] tokenHash);

    void rotate(RefreshSession current, long replacementId, byte[] replacementHash, Instant rotatedAt);

    void revokeFamily(long familyId, RefreshSession.RevocationReason reason, Instant revokedAt);

    void revokeInstallation(
        String tenantId,
        long userId,
        PlatformClient client,
        UUID installationId,
        RefreshSession.RevocationReason reason,
        Instant revokedAt
    );

    void revokeUser(long userId, RefreshSession.RevocationReason reason, Instant revokedAt);
}
