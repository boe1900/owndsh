package com.owndsh.enterprise.model.gateway;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "enterprise.gateway")
public class EnterpriseGatewayProperties {
    private int maxRequestBytes = 32 * 1024 * 1024;
    private int maxSseEventBytes = 1024 * 1024;

    public int getMaxRequestBytes() {
        return maxRequestBytes;
    }

    public void setMaxRequestBytes(int maxRequestBytes) {
        this.maxRequestBytes = requirePositive(maxRequestBytes, "max-request-bytes");
    }

    public int getMaxSseEventBytes() {
        return maxSseEventBytes;
    }

    public void setMaxSseEventBytes(int maxSseEventBytes) {
        this.maxSseEventBytes = requirePositive(maxSseEventBytes, "max-sse-event-bytes");
    }

    void validate() {
        requirePositive(maxRequestBytes, "max-request-bytes");
        requirePositive(maxSseEventBytes, "max-sse-event-bytes");
    }

    private static int requirePositive(int value, String name) {
        if (value <= 0) throw new IllegalArgumentException("enterprise.gateway." + name + " 必须为正数");
        return value;
    }
}
