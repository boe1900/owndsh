package com.owndsh.enterprise.remote;

import java.util.Objects;

public record RemotePeerIdentity(
    String tenantId,
    long actorId,
    String deviceType,
    String deviceId
) {
    public RemotePeerIdentity {
        tenantId = requireText(tenantId, "tenantId", 128);
        if (actorId <= 0) throw new IllegalArgumentException("actorId 必须为正数");
        deviceType = requireText(deviceType, "deviceType", 64);
        deviceId = requireText(deviceId, "deviceId", 128);
    }

    private static String requireText(String value, String name, int max) {
        Objects.requireNonNull(value, name);
        String normalized = value.trim();
        if (normalized.isEmpty() || normalized.length() > max) throw new IllegalArgumentException(name + " 长度非法");
        return normalized;
    }
}
