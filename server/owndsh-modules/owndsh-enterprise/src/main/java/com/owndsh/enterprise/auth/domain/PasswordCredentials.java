package com.owndsh.enterprise.auth.domain;

import java.util.Arrays;
import java.util.Objects;

/**
 * 一次性用户名密码凭据。
 */
public final class PasswordCredentials implements IdentityCredential, AutoCloseable {
    private final String username;
    private final char[] password;

    public PasswordCredentials(String username, char[] password) {
        this.username = Objects.requireNonNull(username, "username");
        if (username.isBlank()) {
            throw new IllegalArgumentException("username 不能为空");
        }
        this.password = Objects.requireNonNull(password, "password").clone();
        if (password.length == 0) {
            throw new IllegalArgumentException("password 不能为空");
        }
    }

    public String username() {
        return username;
    }

    public char[] password() {
        return password.clone();
    }

    @Override
    public void close() {
        Arrays.fill(password, '\0');
    }

    @Override
    public String toString() {
        return "PasswordCredentials[username=" + username + ", password=[REDACTED]]";
    }
}
