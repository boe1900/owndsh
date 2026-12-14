package com.owndsh.enterprise.auth.adapter;

/**
 * 身份源配置不安全或不完整。
 */
public final class IdentitySourceConfigurationException extends RuntimeException {
    public IdentitySourceConfigurationException(String message) {
        super(message);
    }

    public IdentitySourceConfigurationException(String message, Throwable cause) {
        super(message, cause);
    }
}
