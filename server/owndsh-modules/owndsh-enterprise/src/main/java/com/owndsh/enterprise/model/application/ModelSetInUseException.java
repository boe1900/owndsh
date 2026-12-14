package com.owndsh.enterprise.model.application;

import com.owndsh.enterprise.model.persistence.ModelSetDeleteBlockers;

import java.util.Objects;

/**
 * 模型集仍被授权或配额策略引用。
 */
public final class ModelSetInUseException extends RuntimeException {
    public static final String ERROR_CODE = "ENT_RESOURCE_IN_USE";

    private final ModelSetDeleteBlockers blockers;

    public ModelSetInUseException(ModelSetDeleteBlockers blockers) {
        super("模型集仍被授权或配额策略引用");
        this.blockers = Objects.requireNonNull(blockers, "blockers");
    }

    public ModelSetDeleteBlockers blockers() {
        return blockers;
    }
}
