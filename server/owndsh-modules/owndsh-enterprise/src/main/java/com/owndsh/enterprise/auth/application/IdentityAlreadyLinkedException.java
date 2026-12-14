package com.owndsh.enterprise.auth.application;

/**
 * 外部身份已经绑定到不兼容目标。
 */
public final class IdentityAlreadyLinkedException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_IDENTITY_ALREADY_LINKED";

    public IdentityAlreadyLinkedException() {
        super("外部身份已绑定");
    }

    public String errorCode() {
        return ERROR_CODE;
    }
}
