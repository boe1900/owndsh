package com.owndsh.enterprise.session.application;

public final class SessionException extends RuntimeException {
    private final Kind kind;

    public SessionException(Kind kind) {
        super(kind.name());
        this.kind = java.util.Objects.requireNonNull(kind, "kind");
    }

    public Kind kind() {
        return kind;
    }

    public String errorCode() {
        return kind.errorCode;
    }

    public enum Kind {
        FORMAT_UNSUPPORTED("ENT_SESSION_FORMAT_UNSUPPORTED"),
        BATCH_TOO_LARGE("ENT_SESSION_BATCH_TOO_LARGE"),
        SEQ_GAP("ENT_SESSION_SEQ_GAP"),
        DIVERGED("ENT_SESSION_DIVERGED"),
        SOURCE_DEVICE_CONFLICT("ENT_SESSION_SOURCE_DEVICE_CONFLICT"),
        CONTENT_EXPIRED("ENT_SESSION_CONTENT_EXPIRED"),
        NOT_FOUND("ENT_RESOURCE_NOT_FOUND");

        private final String errorCode;

        Kind(String errorCode) {
            this.errorCode = errorCode;
        }

        public String errorCode() {
            return errorCode;
        }
    }
}
