package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.auth.domain.IdentitySource;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;

public record PublicIdentitySource(long id, String name, IdentitySourceType type) {
    public static PublicIdentitySource from(IdentitySource source) {
        return new PublicIdentitySource(source.id(), source.name(), source.type());
    }
}
