package com.owndsh.enterprise.audit;

import com.owndsh.enterprise.common.api.EnterpriseCursorCodec.TimePosition;

import java.time.Instant;
import java.util.List;
import java.util.Objects;

public final class AuditQueryService {
    private final AuditQueryStore store;

    public AuditQueryService(AuditQueryStore store) {
        this.store = Objects.requireNonNull(store, "store");
    }

    public List<AuditEventRecord> list(
        String tenantId,
        TimePosition before,
        int limit,
        AuditFilter filter
    ) {
        return store.list(tenantId, before, limit, filter);
    }

    public int deleteBefore(String tenantId, Instant cutoff, int limit) {
        return store.deleteBefore(tenantId, cutoff, limit);
    }
}
