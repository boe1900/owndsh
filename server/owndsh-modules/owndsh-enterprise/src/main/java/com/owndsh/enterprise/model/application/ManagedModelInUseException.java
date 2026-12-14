package com.owndsh.enterprise.model.application;

import com.owndsh.enterprise.model.persistence.ManagedModelDeleteBlockers;

import java.util.Objects;

/**
 * 模型仍被配置或使用记录引用。
 */
public final class ManagedModelInUseException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_RESOURCE_IN_USE";

    private final ManagedModelDeleteBlockers blockers;

    public ManagedModelInUseException(ManagedModelDeleteBlockers blockers) {
        super("模型仍被配置或使用记录引用");
        this.blockers = Objects.requireNonNull(blockers, "blockers");
    }

    public ManagedModelDeleteBlockers blockers() {
        return blockers;
    }
}
