package com.owndsh.enterprise.auth.application;

import java.util.Arrays;
import java.util.Objects;

/**
 * 一次性身份源秘密。
 */
public final class SecretInput implements AutoCloseable {
    private final char[] value;

    public SecretInput(char[] value) {
        this.value = Objects.requireNonNull(value, "value").clone();
        if (value.length == 0) {
            throw new IllegalArgumentException("secret 不能为空");
        }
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
        return "SecretInput[value=[REDACTED]]";
    }
}
