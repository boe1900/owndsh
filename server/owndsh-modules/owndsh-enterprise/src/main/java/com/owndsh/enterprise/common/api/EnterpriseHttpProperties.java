package com.owndsh.enterprise.common.api;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "enterprise.http")
public final class EnterpriseHttpProperties {
    private int maxJsonRequestBytes = 2 * 1024 * 1024;

    public int getMaxJsonRequestBytes() {
        return maxJsonRequestBytes;
    }

    public void setMaxJsonRequestBytes(int maxJsonRequestBytes) {
        if (maxJsonRequestBytes <= 0) {
            throw new IllegalArgumentException("enterprise.http.max-json-request-bytes 必须为正数");
        }
        this.maxJsonRequestBytes = maxJsonRequestBytes;
    }
}
