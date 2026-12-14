package com.owndsh.enterprise.quota.persistence;

import com.owndsh.enterprise.quota.domain.QuotaWindow;
import com.owndsh.enterprise.quota.domain.QuotaWindowType;

import java.time.Instant;
import java.util.Optional;

public interface QuotaWindowStore {
    QuotaWindow lockOrCreate(
        long newId, String tenantId, long policyId, long userId, QuotaWindowType type, Instant start);

    QuotaWindow lockById(long id);

    Optional<QuotaWindow> findForUser(String tenantId, long policyId, long userId, QuotaWindowType type, Instant start);

    /** 管理读：策略在给定窗口起点跨全部主体的 used/reserved 合计；非持久化实体，不携带行 ID。 */
    Optional<WindowTotals> findAggregated(String tenantId, long policyId, QuotaWindowType type, Instant start);

    void adjust(long id, long reservedDelta, long usedDelta);

    record WindowTotals(long usedTokens, long reservedTokens) {
        public WindowTotals {
            if (usedTokens < 0 || reservedTokens < 0) throw new IllegalArgumentException("窗口合计不能为负数");
        }
    }
}
