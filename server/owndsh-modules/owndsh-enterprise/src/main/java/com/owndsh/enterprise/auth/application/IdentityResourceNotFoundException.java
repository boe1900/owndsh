package com.owndsh.enterprise.auth.application;

/**
 * 身份资源不存在。
 */
public final class IdentityResourceNotFoundException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_RESOURCE_NOT_FOUND";

    public IdentityResourceNotFoundException() {
        super("身份资源不存在");
    }

    public String errorCode() {
        return ERROR_CODE;
    }
}
