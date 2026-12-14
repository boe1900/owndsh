package com.owndsh.enterprise.model.persistence;

/**
 * 模型删除阻塞项。
 */
public record ManagedModelDeleteBlockers(
    long modelGrantCount,
    long modelSetCount,
    long modelQuotaPolicyCount,
    long usageReservationCount,
    long usageLedgerCount
) {
    public ManagedModelDeleteBlockers {
        if (modelGrantCount < 0 || modelSetCount < 0 || modelQuotaPolicyCount < 0
            || usageReservationCount < 0 || usageLedgerCount < 0) {
            throw new IllegalArgumentException("删除阻塞计数不能为负数");
        }
    }

    public boolean isEmpty() {
        return modelGrantCount == 0 && modelSetCount == 0 && modelQuotaPolicyCount == 0
            && usageReservationCount == 0 && usageLedgerCount == 0;
    }
}
