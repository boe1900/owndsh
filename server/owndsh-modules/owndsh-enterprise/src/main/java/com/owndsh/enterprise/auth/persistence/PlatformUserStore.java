package com.owndsh.enterprise.auth.persistence;

import java.time.Instant;

/**
 * Host 平台用户写入端口。
 */
public interface PlatformUserStore {
    boolean isActive(long userId);

    boolean usernameExists(String username);

    void insert(
        long userId,
        String username,
        String displayName,
        String email,
        Instant loginAt
    );
}
