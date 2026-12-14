package com.owndsh.enterprise.auth.application;

import java.util.Objects;

public final class MemberManagementException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    private final Kind kind;

    public MemberManagementException(Kind kind) {
        super(Objects.requireNonNull(kind, "kind").name(), null, false, false);
        this.kind = kind;
    }

    public static MemberManagementException notFound() {
        return new MemberManagementException(Kind.NOT_FOUND);
    }

    public Kind kind() {
        return kind;
    }

    public enum Kind { NOT_FOUND, USERNAME_EXISTS, LAST_ADMIN, LAST_IDENTITY }
}
