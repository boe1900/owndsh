package com.owndsh.enterprise.quota.application;

/**
 * 配额策略已有历史窗口记录。
 */
public final class QuotaPolicyInUseException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_RESOURCE_IN_USE";

    private final long quotaWindowCount;

    public QuotaPolicyInUseException(long quotaWindowCount) {
        super("配额策略已有使用窗口记录");
        if (quotaWindowCount < 1) throw new IllegalArgumentException("配额窗口计数必须为正数");
        this.quotaWindowCount = quotaWindowCount;
    }

    public long quotaWindowCount() {
        return quotaWindowCount;
    }
}
