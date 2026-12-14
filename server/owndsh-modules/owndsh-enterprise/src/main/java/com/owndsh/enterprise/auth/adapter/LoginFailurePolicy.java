package com.owndsh.enterprise.auth.adapter;

import java.util.function.BooleanSupplier;

/**
 * 本地密码失败计数策略。
 */
@FunctionalInterface
public interface LoginFailurePolicy {
    void verify(String username, BooleanSupplier failed);
}
