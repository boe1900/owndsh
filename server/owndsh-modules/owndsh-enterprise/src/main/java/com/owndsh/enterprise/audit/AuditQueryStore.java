package com.owndsh.enterprise.audit;

import com.owndsh.enterprise.common.api.EnterpriseCursorCodec.TimePosition;

import java.time.Instant;
import java.util.List;

public interface AuditQueryStore {
    List<AuditEventRecord> list(String tenantId, TimePosition before, int limit, AuditFilter filter);

    int deleteBefore(String tenantId, Instant cutoff, int limit);
}
