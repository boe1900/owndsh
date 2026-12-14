package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.auth.persistence.AccessGroupDeleteBlockers;

import java.util.Objects;

/**
 * 用户组仍被授权或外部组映射引用。
 */
public final class AccessGroupInUseException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_RESOURCE_IN_USE";

    private final AccessGroupDeleteBlockers blockers;

    public AccessGroupInUseException(AccessGroupDeleteBlockers blockers) {
        super("用户组仍被授权或外部组映射引用");
        this.blockers = Objects.requireNonNull(blockers, "blockers");
    }

    public AccessGroupDeleteBlockers blockers() {
        return blockers;
    }
}
