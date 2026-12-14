package com.owndsh.enterprise.model.application;

import java.util.Arrays;
import java.util.Objects;

public final class ProviderSecretInput implements AutoCloseable {
    private final char[] value;

    public ProviderSecretInput(char[] value) {
        Objects.requireNonNull(value, "value");
        if (value.length == 0 || value.length > 4096) {
            throw new IllegalArgumentException("credential 长度非法");
        }
        this.value = value.clone();
    }

    public char[] value() {
        return value.clone();
    }

    @Override
    public void close() {
        Arrays.fill(value, '\0');
    }

    @Override
    public String toString() {
        return "ProviderSecretInput[value=[REDACTED]]";
    }
}
