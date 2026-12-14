package com.owndsh.enterprise.common.api;

/**
 * 资源占用详情。
 */
public record ResourceInUseDetails(
    long modelGrantCount,
    long modelSetCount,
    long modelQuotaPolicyCount,
    long usageReservationCount,
    long usageLedgerCount
) {
    public ResourceInUseDetails {
        if (modelGrantCount < 0 || modelSetCount < 0 || modelQuotaPolicyCount < 0
            || usageReservationCount < 0 || usageLedgerCount < 0) {
            throw new IllegalArgumentException("资源占用计数不能为负数");
        }
    }
}
