package com.owndsh.enterprise.auth.application;

import java.util.List;

public record AuthSources(String transactionId, String csrfToken, List<PublicIdentitySource> sources) {
    public AuthSources {
        sources = List.copyOf(sources);
        if (sources.isEmpty()) throw new IllegalArgumentException("至少需要一个可用身份源");
    }
}
