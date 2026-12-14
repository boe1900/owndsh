package com.owndsh.enterprise.crypto;

import java.nio.charset.StandardCharsets;

/**
 * 允许派生的秘密用途。
 */
public enum SecretPurpose {
    IDENTITY_SECRET("identity-secret"),
    PROVIDER_SECRET("provider-secret"),
    SKILL_SOURCE("skill-source"),
    SESSION_CONTENT("session-content"),
    API_CURSOR("api-cursor");

    private final byte[] info;

    SecretPurpose(String info) {
        this.info = info.getBytes(StandardCharsets.US_ASCII);
    }

    byte[] info() {
        return info.clone();
    }
}
