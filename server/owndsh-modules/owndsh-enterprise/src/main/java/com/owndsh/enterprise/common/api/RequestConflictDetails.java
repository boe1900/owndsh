package com.owndsh.enterprise.common.api;

import java.util.Objects;

public record RequestConflictDetails(String originalRequestId, Result result) {
    public RequestConflictDetails {
        Objects.requireNonNull(originalRequestId, "originalRequestId");
        Objects.requireNonNull(result, "result");
    }

    public enum Result {
        IN_PROGRESS,
        COMPLETED
    }
}
