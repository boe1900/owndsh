package com.owndsh.enterprise.auth.web;

import com.owndsh.enterprise.auth.application.IdentitySourceSpec;
import com.owndsh.enterprise.auth.application.SecretInput;
import com.owndsh.enterprise.auth.domain.IdentityProvisioningMode;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;
import com.owndsh.enterprise.auth.domain.LdapSettings;
import com.owndsh.enterprise.auth.domain.OidcSettings;

import java.net.URI;
import java.util.Arrays;

/**
 * 身份源创建/更新请求。
 */
public record IdentitySourceWriteRequest(
    IdentitySourceType type,
    IdentityProvisioningMode provisioningMode,
    String name,
    URI issuer,
    String clientId,
    OidcSettings oidc,
    LdapSettings ldap,
    char[] secret
) implements AutoCloseable {
    public IdentitySourceWriteRequest {
        secret = secret == null ? null : secret.clone();
    }

    @Override
    public char[] secret() {
        return secret == null ? null : secret.clone();
    }

    public IdentitySourceSpec spec() {
        return new IdentitySourceSpec(type, provisioningMode, name, issuer, clientId, oidc, ldap);
    }

    public SecretInput secretInput(boolean required) {
        if (secret == null) {
            if (required) throw new IllegalArgumentException("secret 不能为空");
            return null;
        }
        return new SecretInput(secret);
    }

    @Override
    public void close() {
        if (secret != null) Arrays.fill(secret, '\0');
    }

    @Override
    public String toString() {
        return "IdentitySourceWriteRequest[type=" + type + ", provisioningMode=" + provisioningMode
            + ", name=" + name + ", secret=[REDACTED]]";
    }
}
