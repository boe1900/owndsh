package com.owndsh.enterprise.model.application;

public final class ProviderConnectionInUseException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_RESOURCE_IN_USE";
    private final long managedModelCount;

    public ProviderConnectionInUseException(long managedModelCount) {
        super("该连接仍有 " + managedModelCount + " 个受管模型，请先删除模型后再删除连接");
        this.managedModelCount = managedModelCount;
    }

    public long managedModelCount() { return managedModelCount; }
}
