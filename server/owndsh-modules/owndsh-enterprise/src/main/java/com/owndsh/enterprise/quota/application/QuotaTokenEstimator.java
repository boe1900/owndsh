package com.owndsh.enterprise.quota.application;

public final class QuotaTokenEstimator {
    private QuotaTokenEstimator() {
    }

    public static long estimate(int visibleUtf8Bytes, Integer requestedMaxTokens) {
        if (visibleUtf8Bytes < 0 || requestedMaxTokens != null && requestedMaxTokens <= 0) {
            throw new IllegalArgumentException("估算输入与请求输出上限必须合法");
        }
        long input = Math.floorDiv((long) visibleUtf8Bytes + 2L, 3L);
        return Math.addExact(input, requestedMaxTokens == null ? 0L : requestedMaxTokens);
    }
}
