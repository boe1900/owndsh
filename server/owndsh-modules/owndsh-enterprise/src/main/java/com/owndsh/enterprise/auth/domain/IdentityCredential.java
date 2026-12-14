package com.owndsh.enterprise.auth.domain;

/**
 * 身份适配器凭据 marker。
 */
public sealed interface IdentityCredential permits PasswordCredentials, OidcCodeCredentials {
}
