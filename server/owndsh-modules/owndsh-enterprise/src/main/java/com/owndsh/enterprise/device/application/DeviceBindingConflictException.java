package com.owndsh.enterprise.device.application;

public final class DeviceBindingConflictException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_DEVICE_ALREADY_BOUND";

    public DeviceBindingConflictException() {
        super("设备已绑定其他用户", null, false, false);
    }

    public String errorCode() {
        return ERROR_CODE;
    }
}
