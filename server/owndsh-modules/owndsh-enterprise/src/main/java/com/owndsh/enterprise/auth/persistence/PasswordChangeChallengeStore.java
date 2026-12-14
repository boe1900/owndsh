package com.owndsh.enterprise.auth.persistence;

import com.owndsh.enterprise.auth.domain.PasswordChangeChallenge;

import java.util.Optional;

public interface PasswordChangeChallengeStore {
    boolean createChallenge(String token, PasswordChangeChallenge challenge);

    Optional<PasswordChangeChallenge> consumeChallenge(String token);
}
