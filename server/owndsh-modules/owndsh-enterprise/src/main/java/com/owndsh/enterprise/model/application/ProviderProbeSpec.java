package com.owndsh.enterprise.model.application;

import com.owndsh.enterprise.model.domain.ProviderApiProtocol;

import java.net.URI;
import java.util.Objects;

public record ProviderProbeSpec(
    ProviderApiProtocol apiProtocol,
    URI baseUrl,
    String modelDiscoveryPath,
    int connectTimeoutMs,
    int readTimeoutMs
) {
    public ProviderProbeSpec {
        Objects.requireNonNull(apiProtocol, "apiProtocol");
        baseUrl = ProviderConnectionSpec.requireEndpoint(baseUrl);
        modelDiscoveryPath = ProviderConnectionSpec.requireDiscoveryPath(
            modelDiscoveryPath == null ? "/models" : modelDiscoveryPath
        );
        if (connectTimeoutMs < 1 || connectTimeoutMs > 600000
            || readTimeoutMs < 1 || readTimeoutMs > 600000) {
            throw new IllegalArgumentException("connection timeout 非法");
        }
    }
}
