package com.owndsh.enterprise.auth.web;

public record TokenExchangeRequest(
    String grantType,
    String code,
    String clientId,
    String redirectUri,
    String codeVerifier,
    String installationId,
    String refreshToken
) {
    @Override
    public String toString() {
        return "TokenExchangeRequest[grantType=" + grantType + ", clientId=" + clientId
            + ", code=[REDACTED], codeVerifier=[REDACTED], refreshToken=[REDACTED]]";
    }
}
