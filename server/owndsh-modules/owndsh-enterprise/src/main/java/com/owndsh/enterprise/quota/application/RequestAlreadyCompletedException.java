package com.owndsh.enterprise.quota.application;

import java.util.Objects;

public final class RequestAlreadyCompletedException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final String originalRequestId;

    public RequestAlreadyCompletedException(String originalRequestId) {
        super("ENT_REQUEST_ALREADY_COMPLETED");
        this.originalRequestId = Objects.requireNonNull(originalRequestId, "originalRequestId");
    }

    public String originalRequestId() {
        return originalRequestId;
    }
}
