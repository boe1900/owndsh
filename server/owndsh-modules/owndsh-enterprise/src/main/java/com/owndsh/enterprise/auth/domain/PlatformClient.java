package com.owndsh.enterprise.auth.domain;

import java.net.URI;
import java.util.Objects;
import java.util.UUID;

/**
 * 平台固定 public client。
 */
public enum PlatformClient {
    DSH_DESKTOP("dsh-desktop", "harness"),
    ENTERPRISE_ADMIN("enterprise-admin", "console");

    private static final String MOBILE_CALLBACK_URI = "com.owndsh.mobile://oauth/callback";
    private final String clientId;
    private final String deviceType;

    PlatformClient(String clientId, String deviceType) {
        this.clientId = clientId;
        this.deviceType = deviceType;
    }

    public String clientId() {
        return clientId;
    }

    public String deviceType() {
        return deviceType;
    }

    public static PlatformClient parse(String value) {
        for (PlatformClient client : values()) {
            if (client.clientId.equals(value)) return client;
        }
        throw new IllegalArgumentException("未知平台 client_id");
    }

    public void validate(URI redirectUri, UUID installationId, URI adminRedirectUri) {
        Objects.requireNonNull(redirectUri, "redirectUri");
        switch (this) {
            case DSH_DESKTOP -> {
                if (installationId == null || installationId.version() != 4
                    || !isLoopbackCallback(redirectUri) && !MOBILE_CALLBACK_URI.equals(redirectUri.toString())) {
                    throw new IllegalArgumentException("dsh-desktop 参数非法");
                }
            }
            case ENTERPRISE_ADMIN -> {
                if (installationId != null || !redirectUri.equals(adminRedirectUri)) {
                    throw new IllegalArgumentException("enterprise-admin 参数非法");
                }
            }
        }
    }

    private static boolean isLoopbackCallback(URI uri) {
        return "http".equals(uri.getScheme())
            && "127.0.0.1".equals(uri.getHost())
            && uri.getPort() >= 1024
            && uri.getPort() <= 65535
            && uri.getUserInfo() == null
            && uri.getRawAuthority().equals("127.0.0.1:" + uri.getPort())
            && "/callback".equals(uri.getRawPath())
            && uri.getRawQuery() == null
            && uri.getRawFragment() == null;
    }
}
