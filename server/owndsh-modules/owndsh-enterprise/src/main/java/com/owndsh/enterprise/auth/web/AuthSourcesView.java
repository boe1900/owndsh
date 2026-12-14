package com.owndsh.enterprise.auth.web;

import com.owndsh.enterprise.auth.application.AuthSources;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;

import java.util.List;

public record AuthSourcesView(String transactionId, String csrfToken, List<Source> sources) {
    public static AuthSourcesView from(AuthSources value) {
        return new AuthSourcesView(
            value.transactionId(),
            value.csrfToken(),
            value.sources().stream()
                .map(source -> new Source(Long.toString(source.id()), source.name(), source.type()))
                .toList()
        );
    }

    public record Source(String id, String name, IdentitySourceType type) {
    }
}
