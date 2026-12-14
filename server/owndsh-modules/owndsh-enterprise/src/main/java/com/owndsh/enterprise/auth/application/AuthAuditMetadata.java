package com.owndsh.enterprise.auth.application;

import com.owndsh.enterprise.audit.AuditAction;
import com.owndsh.enterprise.audit.AuditMetadata;
import com.owndsh.enterprise.auth.domain.IdentitySourceType;

import java.util.Objects;

public sealed interface AuthAuditMetadata extends AuditMetadata permits
    AuthAuditMetadata.LoginSucceeded,
    AuthAuditMetadata.SessionAuthorized,
    AuthAuditMetadata.LoginFailed,
    AuthAuditMetadata.Logout {

    record LoginSucceeded(String clientId, IdentitySourceType sourceType) implements AuthAuditMetadata {
        public LoginSucceeded {
            requireClient(clientId);
            Objects.requireNonNull(sourceType, "sourceType");
        }

        @Override
        public AuditAction action() {
            return AuditAction.LOGIN_SUCCEEDED;
        }
    }

    record SessionAuthorized(String clientId) implements AuthAuditMetadata {
        public SessionAuthorized {
            requireClient(clientId);
        }

        @Override
        public AuditAction action() {
            return AuditAction.LOGIN_SUCCEEDED;
        }
    }

    record LoginFailed(String clientId, IdentitySourceType sourceType) implements AuthAuditMetadata {
        public LoginFailed {
            requireClient(clientId);
            Objects.requireNonNull(sourceType, "sourceType");
        }

        @Override
        public AuditAction action() {
            return AuditAction.LOGIN_FAILED;
        }
    }

    record Logout(String clientId) implements AuthAuditMetadata {
        public Logout {
            requireClient(clientId);
        }

        @Override
        public AuditAction action() {
            return AuditAction.LOGOUT;
        }
    }

    private static void requireClient(String clientId) {
        if (clientId == null || clientId.isBlank()) throw new IllegalArgumentException("clientId 不能为空");
    }
}
