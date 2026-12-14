package com.owndsh.enterprise.audit;

public sealed interface UserGovernanceAuditMetadata extends AuditMetadata permits
    UserGovernanceAuditMetadata.RoleAssigned,
    UserGovernanceAuditMetadata.StatusChanged {

    record RoleAssigned(int roleCount) implements UserGovernanceAuditMetadata {
        public RoleAssigned {
            if (roleCount < 1) throw new IllegalArgumentException("roleCount 必须为正数");
        }

        @Override
        public AuditAction action() {
            return AuditAction.ROLE_ASSIGNED;
        }
    }

    record StatusChanged(String previousStatus, String currentStatus) implements UserGovernanceAuditMetadata {
        public StatusChanged {
            if (previousStatus == null || previousStatus.isBlank() || currentStatus == null
                || currentStatus.isBlank() || previousStatus.equals(currentStatus)) {
                throw new IllegalArgumentException("状态变化 metadata 非法");
            }
        }

        @Override
        public AuditAction action() {
            return AuditAction.USER_STATUS_CHANGED;
        }
    }
}
