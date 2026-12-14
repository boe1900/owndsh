package com.owndsh.enterprise.quota.application;

public record UsageTokens(long inputTokens, long outputTokens, long cacheTokens) {
    public UsageTokens {
        if (inputTokens < 0 || outputTokens < 0 || cacheTokens < 0) {
            throw new IllegalArgumentException("usage Token 不能为负数");
        }
        Math.addExact(Math.addExact(inputTokens, outputTokens), cacheTokens);
    }

    public long totalTokens() {
        return Math.addExact(Math.addExact(inputTokens, outputTokens), cacheTokens);
    }
}
