package com.owndsh.enterprise.quota.application;

public final class QuotaResourceNotFoundException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    public QuotaResourceNotFoundException() {
        super("配额资源不存在");
    }
}
