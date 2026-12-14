package com.owndsh.enterprise.auth.adapter;

import com.owndsh.enterprise.auth.domain.IdentitySourceType;

import java.util.Objects;

/**
 * 身份源连接检查结果。
 */
public record IdentitySourceConnection(IdentitySourceType type, boolean ok, String diagnostic) {
    public IdentitySourceConnection {
        Objects.requireNonNull(type, "type");
        Objects.requireNonNull(diagnostic, "diagnostic");
        if (diagnostic.isBlank() || diagnostic.length() > 64) {
            throw new IllegalArgumentException("diagnostic 非法");
        }
    }

    public static IdentitySourceConnection ready(IdentitySourceType type) {
        return new IdentitySourceConnection(type, true, "READY");
    }
}
