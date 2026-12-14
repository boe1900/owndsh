package com.owndsh.enterprise.auth.application;

import java.util.Objects;

public final class PasswordChangeRequiredException extends RuntimeException {
    private final String challengeToken;
    private final boolean rejected;

    public PasswordChangeRequiredException(String challengeToken, boolean rejected) {
        super("必须修改初始密码", null, false, false);
        this.challengeToken = Objects.requireNonNull(challengeToken, "challengeToken");
        this.rejected = rejected;
    }

    public String challengeToken() {
        return challengeToken;
    }

    public boolean rejected() {
        return rejected;
    }
}
