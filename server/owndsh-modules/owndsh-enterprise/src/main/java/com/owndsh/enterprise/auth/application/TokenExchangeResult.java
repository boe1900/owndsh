package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.auth.domain.PlatformClient;

public record TokenExchangeResult(
    String accessToken,
    String tokenType,
    long expiresIn,
    String clientId,
    String refreshToken,
    Long refreshExpiresIn
) {
    public TokenExchangeResult(String accessToken, String tokenType, long expiresIn, String clientId) {
        this(accessToken, tokenType, expiresIn, clientId, null, null);
    }

    public static TokenExchangeResult from(IssuedPlatformSession session, PlatformClient client) {
        return new TokenExchangeResult(session.accessToken(), "Bearer", session.expiresIn(), client.clientId());
    }

    public static TokenExchangeResult withRefresh(
        IssuedPlatformSession session,
        PlatformClient client,
        String refreshToken,
        long refreshExpiresIn
    ) {
        return new TokenExchangeResult(
            session.accessToken(), "Bearer", session.expiresIn(), client.clientId(),
            refreshToken, refreshExpiresIn
        );
    }
}
