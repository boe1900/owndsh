package com.owndsh.enterprise.common.api;

import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.common.core.utils.ServletUtils;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

public record EnterpriseRequestMetadata(String requestId, String sourceIp, byte[] userAgentHash) {
    public EnterpriseRequestMetadata {
        userAgentHash = userAgentHash == null ? null : userAgentHash.clone();
    }

    public static EnterpriseRequestMetadata from(HttpServletRequest request) {
        return new EnterpriseRequestMetadata(
            EnterpriseRequestIds.current(request),
            ServletUtils.getClientIP(request),
            hash(request.getHeader("User-Agent"))
        );
    }

    @Override
    public byte[] userAgentHash() {
        return userAgentHash == null ? null : userAgentHash.clone();
    }

    private static byte[] hash(String userAgent) {
        if (userAgent == null || userAgent.isBlank()) return null;
        try {
            return MessageDigest.getInstance("SHA-256").digest(userAgent.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 不可用", exception);
        }
    }
}
