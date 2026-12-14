package com.owndsh.enterprise.model.application;

public final class ProviderInUseException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_RESOURCE_IN_USE";
    private final long connectionCount;

    public ProviderInUseException(long connectionCount) {
        super("该供应商仍有 " + connectionCount + " 个连接，请先删除连接后再删除供应商");
        this.connectionCount = connectionCount;
    }

    public long connectionCount() { return connectionCount; }
}
