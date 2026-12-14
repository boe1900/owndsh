package com.owndsh.system.event;

import java.util.Objects;

public record UserGovernanceChangedEvent(
    long userId,
    Kind kind,
    int roleCount,
    String previousStatus,
    String currentStatus
) {
    public UserGovernanceChangedEvent {
        if (userId <= 0) throw new IllegalArgumentException("userId 必须为正数");
        Objects.requireNonNull(kind, "kind");
        if (kind == Kind.ROLES_ASSIGNED) {
            if (roleCount < 1 || previousStatus != null || currentStatus != null) {
                throw new IllegalArgumentException("角色分配事件字段非法");
            }
        } else if (roleCount != 0 || previousStatus == null || previousStatus.isBlank()
            || currentStatus == null || currentStatus.isBlank() || previousStatus.equals(currentStatus)) {
            throw new IllegalArgumentException("用户状态变化事件字段非法");
        }
    }

    public static UserGovernanceChangedEvent rolesAssigned(long userId, int roleCount) {
        return new UserGovernanceChangedEvent(userId, Kind.ROLES_ASSIGNED, roleCount, null, null);
    }

    public static UserGovernanceChangedEvent statusChanged(
        long userId,
        String previousStatus,
        String currentStatus
    ) {
        return new UserGovernanceChangedEvent(userId, Kind.STATUS_CHANGED, 0, previousStatus, currentStatus);
    }

    public enum Kind {
        ROLES_ASSIGNED,
        STATUS_CHANGED
    }
}
