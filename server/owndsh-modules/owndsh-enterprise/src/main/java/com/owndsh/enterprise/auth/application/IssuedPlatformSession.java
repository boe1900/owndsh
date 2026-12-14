package com.owndsh.enterprise.auth.application;

/**
 * 已签发平台会话。
 */
public record IssuedPlatformSession(String accessToken, long expiresIn) {
    public IssuedPlatformSession {
        if (accessToken == null || accessToken.isBlank() || expiresIn <= 0) {
            throw new IllegalArgumentException("平台会话签发结果非法");
        }
    }
}
