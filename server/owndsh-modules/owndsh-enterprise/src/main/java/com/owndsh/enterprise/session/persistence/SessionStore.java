package com.owndsh.enterprise.session.persistence;

import com.owndsh.enterprise.crypto.EncryptedSecret;
import com.owndsh.enterprise.session.domain.SessionEventRecord;
import com.owndsh.enterprise.session.domain.SessionReplica;
import com.owndsh.enterprise.session.domain.SessionReplicationBatch;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

public interface SessionStore {
    Optional<SessionReplica> findOwned(String tenantId, long ownerUserId, String sessionId);

    Optional<SessionReplica> findOwnedForUpdate(String tenantId, long ownerUserId, String sessionId);

    Optional<SessionReplica> findById(String tenantId, long replicaId);

    Optional<SessionReplica> findByIdForUpdate(String tenantId, long replicaId);

    boolean insertReplicaIfAbsent(
        long id,
        String tenantId,
        String sessionId,
        long ownerUserId,
        long sourceDeviceId,
        EncryptedSecret header,
        EncryptedSecret title,
        byte[] initialRollingHash,
        Instant now
    );

    Optional<SessionReplicationBatch> findBatch(String tenantId, String idempotencyKey);

    boolean insertBatchIfAbsent(SessionReplicationBatch batch);

    void insertEvents(List<SessionEventRecord> events);

    boolean append(
        String tenantId,
        long replicaId,
        long expectedLastSeq,
        long toSeq,
        int eventCount,
        byte[] resultHash,
        EncryptedSecret title,
        Instant now
    );

    List<SessionReplica> listOwnedActive(String tenantId, long ownerUserId, long afterId, int limit);

    List<SessionReplica> listAdmin(String tenantId, long afterId, int limit);

    List<SessionEventRecord> listEvents(String tenantId, long replicaId, long fromSeq, int limit);

    Optional<byte[]> findRollingHash(String tenantId, long replicaId, long seq);

    boolean tombstone(String tenantId, long replicaId, SessionReplica.Status status, Instant now);

    List<SessionReplica> lockExpiredCandidates(String tenantId, Instant cutoff, int limit);
}
