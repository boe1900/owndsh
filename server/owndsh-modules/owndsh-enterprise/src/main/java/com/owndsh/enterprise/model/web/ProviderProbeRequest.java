package com.owndsh.enterprise.model.web;

import com.owndsh.enterprise.model.application.ProviderProbeSpec;
import com.owndsh.enterprise.model.application.ProviderSecretInput;
import com.owndsh.enterprise.model.domain.ProviderApiProtocol;

import java.net.URI;
import java.util.Arrays;

public record ProviderProbeRequest(
    String apiProtocol,
    URI baseUrl,
    String modelDiscoveryPath,
    char[] credential,
    int connectTimeoutMs,
    int readTimeoutMs
) implements AutoCloseable {
    public ProviderProbeRequest {
        credential = credential == null ? null : credential.clone();
    }

    public ProviderProbeSpec spec() {
        return new ProviderProbeSpec(
            ProviderApiProtocol.fromValue(apiProtocol),
            baseUrl,
            modelDiscoveryPath,
            connectTimeoutMs,
            readTimeoutMs
        );
    }

    public ProviderSecretInput createSecret() {
        if (credential == null) throw new IllegalArgumentException("credential 不能为空");
        return new ProviderSecretInput(credential);
    }

    @Override
    public void close() {
        if (credential != null) Arrays.fill(credential, '\0');
    }

    @Override
    public String toString() {
        return "ProviderProbeRequest[credential=[REDACTED]]";
    }
}
