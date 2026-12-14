package com.owndsh.enterprise.auth.web;

import com.owndsh.enterprise.auth.domain.AccessGroup;

import java.util.List;

public record AccessGroupView(
    String id,
    String name,
    List<String> manualMemberIds,
    int memberCount,
    long revision
) {
    public static AccessGroupView from(AccessGroup value) {
        return new AccessGroupView(
            Long.toString(value.id()), value.name(), value.manualMemberIds().stream().map(String::valueOf).toList(),
            value.memberCount(), value.revision()
        );
    }
}
