package com.owndsh.enterprise.auth.domain;

import java.util.Objects;

public final class LdapDirectory {
    private LdapDirectory() {
    }

    public record User(String dn, IdentityPrincipal principal) {
        public User {
            dn = requireText(dn, "dn");
            Objects.requireNonNull(principal, "principal");
        }
    }

    public record Group(String dn, String displayName) {
        public Group {
            dn = requireText(dn, "dn");
            displayName = requireText(displayName, "displayName");
        }
    }

    private static String requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) throw new IllegalArgumentException(name + " 不能为空");
        return value;
    }
}
