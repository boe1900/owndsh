package com.owndsh.enterprise.auth.domain;

import java.net.URI;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * 平台一次性授权码记录。
 */
public record PlatformAuthorizationCode(
    String code,
    PlatformClient client,
    URI redirectUri,
    String codeChallenge,
    long userId,
    UUID installationId,
    String sessionDeviceId,
    Instant issuedAt
) {
    public PlatformAuthorizationCode {
        if (code == null || code.isBlank() || codeChallenge == null || codeChallenge.isBlank()) {
            throw new IllegalArgumentException("授权码/challenge 不能为空");
        }
        Objects.requireNonNull(client, "client");
        Objects.requireNonNull(redirectUri, "redirectUri");
        if (userId <= 0) throw new IllegalArgumentException("userId 必须为正数");
        if (sessionDeviceId == null || sessionDeviceId.isBlank()) {
            throw new IllegalArgumentException("sessionDeviceId 不能为空");
        }
        Objects.requireNonNull(issuedAt, "issuedAt");
    }
}
