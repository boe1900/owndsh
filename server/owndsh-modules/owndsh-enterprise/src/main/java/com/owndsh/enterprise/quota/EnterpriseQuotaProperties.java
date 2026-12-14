package com.owndsh.enterprise.quota;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "enterprise.quota")
public final class EnterpriseQuotaProperties {
    private String deploymentTimeZone = "Asia/Shanghai";

    public String getDeploymentTimeZone() {
        return deploymentTimeZone;
    }

    public void setDeploymentTimeZone(String deploymentTimeZone) {
        this.deploymentTimeZone = deploymentTimeZone;
    }
}
