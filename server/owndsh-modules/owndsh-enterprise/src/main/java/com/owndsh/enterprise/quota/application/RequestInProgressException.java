package com.owndsh.enterprise.quota.application;

import java.util.Objects;

public final class RequestInProgressException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final String originalRequestId;

    public RequestInProgressException(String originalRequestId) {
        super("ENT_REQUEST_IN_PROGRESS");
        this.originalRequestId = Objects.requireNonNull(originalRequestId, "originalRequestId");
    }

    public String originalRequestId() {
        return originalRequestId;
    }
}
