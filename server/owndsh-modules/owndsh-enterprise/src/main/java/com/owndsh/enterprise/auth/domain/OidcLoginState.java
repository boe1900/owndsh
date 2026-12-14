package com.owndsh.enterprise.auth.domain;

import java.net.URI;
import java.time.Instant;
import java.util.Objects;

/**
 * OIDC 登录回调状态。
 */
public record OidcLoginState(
    String state,
    String transactionId,
    long sourceId,
    String nonce,
    String codeVerifier,
    URI callbackUri,
    Instant createdAt
) {
    public OidcLoginState {
        requireText(state, "state");
        requireText(transactionId, "transactionId");
        if (sourceId <= 0) throw new IllegalArgumentException("sourceId 必须为正数");
        requireText(nonce, "nonce");
        requireText(codeVerifier, "codeVerifier");
        Objects.requireNonNull(callbackUri, "callbackUri");
        Objects.requireNonNull(createdAt, "createdAt");
    }

    private static void requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) throw new IllegalArgumentException(name + " 不能为空");
    }
}
