package com.owndsh.enterprise.auth.persistence;

import com.owndsh.enterprise.auth.domain.PlatformAuthorizationCode;

import java.util.Optional;

public interface AuthorizationCodeStore {
    boolean createCode(PlatformAuthorizationCode authorizationCode);

    Optional<PlatformAuthorizationCode> consumeCode(String code);

    void cancelCode(String code);
}
