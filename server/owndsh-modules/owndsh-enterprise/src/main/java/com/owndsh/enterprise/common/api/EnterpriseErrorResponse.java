package com.owndsh.enterprise.common.api;

import java.util.Objects;

/**
 * 企业 API 失败响应。
 */
public record EnterpriseErrorResponse(EnterpriseError error) {
    public EnterpriseErrorResponse {
        Objects.requireNonNull(error, "error");
    }
}
