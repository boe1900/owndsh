package com.owndsh.enterprise.auth.application;

/**
 * 身份绑定解析结果。
 */
public record IdentityLinkResult(long userId, boolean linkedNow, boolean userProvisioned) {
    public IdentityLinkResult {
        if (userId <= 0) throw new IllegalArgumentException("身份绑定结果 ID 非法");
    }
}
