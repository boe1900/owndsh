package com.owndsh.enterprise.auth.domain;

import java.util.Objects;

/**
 * OIDC claim 白名单映射。
 */
public record OidcClaimMapping(
    String username,
    String displayName,
    String email,
    String groups
) {
    public OidcClaimMapping {
        username = requireClaim(username, "username");
        displayName = requireClaim(displayName, "displayName");
        email = optionalClaim(email, "email");
        groups = optionalClaim(groups, "groups");
    }

    public static OidcClaimMapping defaults() {
        return new OidcClaimMapping("preferred_username", "name", "email", "groups");
    }

    private static String requireClaim(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank() || value.length() > 128) {
            throw new IllegalArgumentException(name + " claim 非法");
        }
        return value;
    }

    private static String optionalClaim(String value, String name) {
        return value == null ? null : requireClaim(value, name);
    }
}
