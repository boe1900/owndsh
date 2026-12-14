package com.owndsh.enterprise.remote;

import java.util.Optional;

@FunctionalInterface
public interface RemotePeerAuthenticator {
    Optional<RemotePeerIdentity> authenticate(String token);
}
