package com.owndsh.enterprise.common.api;

import java.util.Objects;
import java.util.UUID;

/**
 * 企业 API 公共输入校验。
 */
public final class EnterpriseApiValidation {
    private EnterpriseApiValidation() {
    }

    public static void requireUuidV4(UUID value, String name) {
        Objects.requireNonNull(value, name);
        if (value.version() != 4 || value.variant() != 2) {
            throw new IllegalArgumentException(name + " 必须是 UUID v4");
        }
    }

    public static int requirePageLimit(int limit) {
        if (limit < 1 || limit > 200) {
            throw new IllegalArgumentException("limit 必须在 1..200");
        }
        return limit;
    }
}
