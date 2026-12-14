package com.owndsh.enterprise.model.application;

import java.util.Objects;

public record BootstrapUser(long id, String username, String displayName, Long departmentId) {
    public BootstrapUser {
        if (id <= 0 || departmentId != null && departmentId <= 0) throw new IllegalArgumentException("用户 ID 非法");
        username = requireText(username, "username");
        displayName = requireText(displayName, "displayName");
    }

    private static String requireText(String value, String name) {
        Objects.requireNonNull(value, name);
        if (value.isBlank()) throw new IllegalArgumentException(name + " 不能为空");
        return value;
    }
}
