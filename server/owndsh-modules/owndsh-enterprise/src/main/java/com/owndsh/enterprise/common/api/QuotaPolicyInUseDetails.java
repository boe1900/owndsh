package com.owndsh.enterprise.common.api;

/**
 * 配额策略资源占用详情。
 */
public record QuotaPolicyInUseDetails(long quotaWindowCount) {
    public QuotaPolicyInUseDetails {
        if (quotaWindowCount < 0) throw new IllegalArgumentException("资源占用计数不能为负数");
    }
}
