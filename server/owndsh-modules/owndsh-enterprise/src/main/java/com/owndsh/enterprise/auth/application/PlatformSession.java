package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.auth.domain.PlatformClient;

import java.util.Objects;

/**
 * 当前平台会话。
 */
public record PlatformSession(long userId, PlatformClient client, String deviceType, String deviceId) {
    public PlatformSession {
        if (userId <= 0) throw new IllegalArgumentException("userId 必须为正数");
        Objects.requireNonNull(client, "client");
        if (deviceType == null || deviceType.isBlank() || deviceId == null || deviceId.isBlank()) {
            throw new IllegalArgumentException("平台会话终端信息不完整");
        }
        if (!client.deviceType().equals(deviceType)) {
            throw new IllegalArgumentException("平台 client 与终端类型不匹配");
        }
    }
}
