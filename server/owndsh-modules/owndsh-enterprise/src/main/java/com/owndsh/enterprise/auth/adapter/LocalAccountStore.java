package com.owndsh.enterprise.auth.adapter;

import java.util.Optional;

/**
 * 本地账号查询端口。
 */
public interface LocalAccountStore {
    Optional<LocalAccount> findByUsername(String username);

    default boolean changePasswordIfRequired(long userId, String expectedHash, String newHash) {
        return false;
    }

    default boolean changePassword(long userId, String expectedHash, String newHash) {
        return false;
    }
}
