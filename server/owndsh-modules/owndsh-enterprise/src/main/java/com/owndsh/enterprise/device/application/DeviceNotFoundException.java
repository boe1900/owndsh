package com.owndsh.enterprise.device.application;

public final class DeviceNotFoundException extends RuntimeException {
    public DeviceNotFoundException() {
        super("设备不存在", null, false, false);
    }
}
