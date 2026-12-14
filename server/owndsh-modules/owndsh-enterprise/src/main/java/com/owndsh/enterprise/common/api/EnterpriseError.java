package com.owndsh.enterprise.common.api;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.util.Objects;

/**
 * 企业 API 稳定错误。
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record EnterpriseError(
    String code,
    String message,
    String requestId,
    boolean retryable,
    Object details
) {
    public EnterpriseError {
        code = requireText(code, "code");
        message = requireText(message, "message");
        requestId = requireText(requestId, "requestId");
    }

    private static String requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) throw new IllegalArgumentException(name + " 不能为空");
        return value;
    }
}
