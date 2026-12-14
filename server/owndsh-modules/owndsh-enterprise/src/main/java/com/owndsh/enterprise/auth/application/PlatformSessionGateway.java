package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.auth.domain.PlatformClient;

/**
 * 平台会话网关。
 */
public interface PlatformSessionGateway {
    IssuedPlatformSession issue(long userId, PlatformClient client, String deviceId);

    /**
     * @throws PlatformSessionRevokedException 当前 Token 已由设备撤销流程失效
     */
    PlatformSession current();

    void logoutCurrent();

    void revokeHarnessDevice(long userId, String installationId);

    void revokeUser(long userId);
}
