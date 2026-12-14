package com.owndsh.enterprise.auth.domain;

import java.util.List;
import java.util.Objects;

/**
 * 已完成外部校验的统一身份。
 */
public record IdentityPrincipal(
    String sourceId,
    IdentitySourceType sourceType,
    String externalSubject,
    String username,
    String displayName,
    String email,
    List<String> externalGroups,
    boolean externalGroupsPresent
) {
    public IdentityPrincipal {
        requireText(sourceId, "sourceId");
        Objects.requireNonNull(sourceType, "sourceType");
        requireText(externalSubject, "externalSubject");
        requireText(username, "username");
        requireText(displayName, "displayName");
        externalGroups = List.copyOf(Objects.requireNonNull(externalGroups, "externalGroups"));
        if (externalGroups.stream().anyMatch(group -> group == null || group.isBlank())) {
            throw new IllegalArgumentException("externalGroups 不能包含空值");
        }
    }

    public IdentityPrincipal(
        String sourceId,
        IdentitySourceType sourceType,
        String externalSubject,
        String username,
        String displayName,
        String email,
        List<String> externalGroups
    ) {
        this(sourceId, sourceType, externalSubject, username, displayName, email, externalGroups, true);
    }

    private static void requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) {
            throw new IllegalArgumentException(name + " 不能为空");
        }
    }
}
