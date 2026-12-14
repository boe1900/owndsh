package com.owndsh.enterprise.model.web;

import com.owndsh.enterprise.model.application.ProviderSpec;

public record ProviderWriteRequest(String name, String description) {
    public ProviderWriteRequest {
        description = description == null ? "" : description;
    }

    public ProviderSpec spec() { return new ProviderSpec(name, description); }
}
