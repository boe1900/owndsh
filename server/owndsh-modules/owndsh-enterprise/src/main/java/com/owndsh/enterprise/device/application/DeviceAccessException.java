package com.owndsh.enterprise.device.application;

public final class DeviceAccessException extends RuntimeException {
    private final String code;

    public DeviceAccessException(String code) {
        super("设备访问被拒绝", null, false, false);
        if (!"ENT_DEVICE_REVOKED".equals(code) && !"ENT_PERMISSION_DENIED".equals(code)) {
            throw new IllegalArgumentException("非法设备访问错误码");
        }
        this.code = code;
    }

    public String code() {
        return code;
    }
}
