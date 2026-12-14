package com.owndsh.enterprise.auth.web;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.owndsh.enterprise.auth.domain.IdentityProvisioningMode;
import com.owndsh.enterprise.auth.domain.IdentitySource;
import com.owndsh.enterprise.auth.domain.IdentitySourceStatus;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;
import com.owndsh.enterprise.auth.domain.LdapSettings;
import com.owndsh.enterprise.auth.domain.OidcSettings;

import java.net.URI;
import java.time.Instant;

/**
 * 身份源安全管理视图。
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record IdentitySourceView(
    String id,
    IdentitySourceType type,
    IdentityProvisioningMode provisioningMode,
    String name,
    URI issuer,
    String clientId,
    OidcSettings oidc,
    LdapSettings ldap,
    boolean secretConfigured,
    IdentitySourceStatus status,
    long revision,
    Instant createdAt,
    Instant updatedAt,
    Instant lastTestedAt,
    Boolean lastTestOk,
    String lastTestDiagnostic
) {
    public static IdentitySourceView from(IdentitySource source) {
        return new IdentitySourceView(
            Long.toString(source.id()),
            source.type(),
            source.provisioningMode(),
            source.name(),
            source.issuer(),
            source.clientId(),
            source.oidc(),
            source.ldap(),
            source.secretConfigured(),
            source.status(),
            source.revision(),
            source.createdAt(),
            source.updatedAt(),
            source.lastTestedAt(),
            source.lastTestOk(),
            source.lastTestDiagnostic()
        );
    }
}
