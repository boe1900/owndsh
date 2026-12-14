package com.owndsh.enterprise.common.api;

import java.util.Objects;

/**
 * 企业 API 成功响应。
 */
public record EnterpriseResponse<T>(T data, String requestId) {
    public EnterpriseResponse {
        Objects.requireNonNull(data, "data");
        requestId = requireText(requestId);
    }

    private static String requireText(String value) {
        Objects.requireNonNull(value, "requestId");
        if (value.isBlank()) throw new IllegalArgumentException("requestId 不能为空");
        return value;
    }
}
