package com.owndsh.enterprise.auth.adapter;

import com.owndsh.enterprise.auth.domain.IdentityPrincipal;

import java.util.Objects;

public final class LocalPasswordChangeRequiredException extends RuntimeException {
    private final IdentityPrincipal principal;

    public LocalPasswordChangeRequiredException(IdentityPrincipal principal) {
        super("LOCAL 账号必须修改初始密码", null, false, false);
        this.principal = Objects.requireNonNull(principal, "principal");
    }

    public IdentityPrincipal principal() {
        return principal;
    }
}
