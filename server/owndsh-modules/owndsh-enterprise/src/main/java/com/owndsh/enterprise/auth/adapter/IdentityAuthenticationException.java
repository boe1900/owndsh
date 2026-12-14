package com.owndsh.enterprise.auth.adapter;

/**
 * 统一身份认证失败。
 */
public final class IdentityAuthenticationException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_AUTH_REQUIRED";

    public IdentityAuthenticationException() {
        super("身份认证失败");
    }

    public IdentityAuthenticationException(Throwable cause) {
        super("身份认证失败", cause);
    }

    public String errorCode() {
        return ERROR_CODE;
    }
}
