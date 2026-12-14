package com.owndsh.enterprise.crypto;

/**
 * 秘密加解密失败。
 */
public final class SecretCipherException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    SecretCipherException(Throwable cause) {
        super("秘密加解密失败", cause);
    }
}
