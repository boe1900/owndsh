package com.owndsh.system.event;

import cn.hutool.core.util.ArrayUtil;
import lombok.RequiredArgsConstructor;
import com.owndsh.system.domain.SysUserRole;
import com.owndsh.system.mapper.SysUserRoleMapper;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

import java.util.Objects;

@Component
@RequiredArgsConstructor
public final class UserGovernanceEventPublisher {
    private final SysUserRoleMapper userRoles;
    private final ApplicationEventPublisher events;

    public void rolesAssigned(Long userId, Long[] requestedRoleIds) {
        if (userId == null || ArrayUtil.isEmpty(requestedRoleIds)) return;
        int roleCount = Math.toIntExact(
            userRoles.lambda().eq(SysUserRole::getUserId, userId).count()
        );
        if (roleCount > 0) {
            events.publishEvent(UserGovernanceChangedEvent.rolesAssigned(userId, roleCount));
        }
    }

    public void statusChanged(Long userId, String previousStatus, String currentStatus) {
        if (userId == null || Objects.equals(previousStatus, currentStatus)) return;
        events.publishEvent(UserGovernanceChangedEvent.statusChanged(userId, previousStatus, currentStatus));
    }
}
