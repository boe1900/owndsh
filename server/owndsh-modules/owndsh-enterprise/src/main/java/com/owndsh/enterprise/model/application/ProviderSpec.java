package com.owndsh.enterprise.model.application;

import java.util.Objects;

public record ProviderSpec(String name, String description) {
    public ProviderSpec(String name) { this(name, ""); }
    public ProviderSpec { if (name == null || name.isBlank() || name.length() > 120) throw new IllegalArgumentException("name 非法"); if (description == null || description.length() > 500) throw new IllegalArgumentException("description 非法"); }
}
