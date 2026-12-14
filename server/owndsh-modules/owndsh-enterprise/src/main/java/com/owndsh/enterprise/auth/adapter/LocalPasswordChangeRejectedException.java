package com.owndsh.enterprise.auth.adapter;

public final class LocalPasswordChangeRejectedException extends RuntimeException {
    private final Kind kind;

    public LocalPasswordChangeRejectedException() {
        this(Kind.NEW_PASSWORD_REJECTED);
    }

    private LocalPasswordChangeRejectedException(Kind kind) {
        super(kind.name(), null, false, false);
        this.kind = kind;
    }

    public static LocalPasswordChangeRejectedException currentPasswordInvalid() {
        return new LocalPasswordChangeRejectedException(Kind.CURRENT_PASSWORD_INVALID);
    }

    public static LocalPasswordChangeRejectedException localPasswordUnavailable() {
        return new LocalPasswordChangeRejectedException(Kind.LOCAL_PASSWORD_UNAVAILABLE);
    }

    public Kind kind() {
        return kind;
    }

    public enum Kind { NEW_PASSWORD_REJECTED, CURRENT_PASSWORD_INVALID, LOCAL_PASSWORD_UNAVAILABLE }
}
