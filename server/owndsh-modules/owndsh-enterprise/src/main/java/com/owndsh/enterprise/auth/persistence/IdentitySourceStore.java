package com.owndsh.enterprise.auth.persistence;

import com.owndsh.enterprise.auth.domain.IdentitySource;
import com.owndsh.enterprise.auth.domain.IdentitySourceStatus;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/**
 * 身份源存储端口。
 */
public interface IdentitySourceStore {
    List<IdentitySource> list(String tenantId, long afterId, int limit);

    List<IdentitySource> listActive(String tenantId, int limit);

    Optional<IdentitySource> find(String tenantId, long sourceId);

    void insert(IdentitySource source);

    boolean update(IdentitySource source, long expectedRevision);

    boolean updateStatus(
        String tenantId,
        long sourceId,
        IdentitySourceStatus status,
        long expectedRevision,
        Instant updatedAt
    );

    boolean recordConnectionTest(
        String tenantId,
        long sourceId,
        boolean ok,
        String diagnostic,
        Instant testedAt
    );
}
