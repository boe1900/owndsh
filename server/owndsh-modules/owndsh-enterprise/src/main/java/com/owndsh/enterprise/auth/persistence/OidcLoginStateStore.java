package com.owndsh.enterprise.auth.persistence;

import com.owndsh.enterprise.auth.domain.OidcLoginState;

import java.util.Optional;

public interface OidcLoginStateStore {
    boolean createOidcState(OidcLoginState state);

    Optional<OidcLoginState> consumeOidcState(String state);
}
