package com.owndsh.enterprise.auth.web;

import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.enterprise.auth.EnterpriseIdentityProperties;
import com.owndsh.enterprise.auth.application.AuthFlowException;
import com.owndsh.enterprise.auth.application.PlatformSession;
import com.owndsh.enterprise.auth.application.PlatformSessionGateway;
import com.owndsh.enterprise.auth.domain.ConsoleDevOrigins;
import com.owndsh.enterprise.auth.domain.PlatformClient;
import com.owndsh.enterprise.common.api.EnterpriseRequestIds;
import com.owndsh.enterprise.common.api.EnterpriseRequestMetadata;
import org.springframework.stereotype.Component;

import java.util.Objects;

/**
 * Host 管理员请求上下文解析器。
 */
@Component
public final class OwnDshIdentityAdminRequestContextResolver implements IdentityAdminRequestContextResolver {
    private final String tenantId;
    private final PlatformSessionGateway sessions;
    private final ConsoleDevOrigins consoleDevOrigins;

    public OwnDshIdentityAdminRequestContextResolver(
        EnterpriseIdentityProperties properties,
        PlatformSessionGateway sessions
    ) {
        this.tenantId = Objects.requireNonNull(properties.getTenantId(), "enterprise.tenant-id");
        this.sessions = Objects.requireNonNull(sessions, "sessions");
        this.consoleDevOrigins = ConsoleDevOrigins.of(properties.getConsoleDevOrigins());
        if (tenantId.isBlank()) throw new IllegalArgumentException("enterprise.tenant-id 不能为空");
    }

    @Override
    public EnterpriseRequestContext resolve(HttpServletRequest request) {
        AdminSessionCookie.requireSameOriginForUnsafe(request, consoleDevOrigins);
        PlatformSession session = sessions.current();
        if (session.client() != PlatformClient.ENTERPRISE_ADMIN) {
            throw new AuthFlowException("ENT_AUTH_REQUIRED");
        }
        EnterpriseRequestMetadata metadata = EnterpriseRequestMetadata.from(request);
        return new EnterpriseRequestContext(
            tenantId,
            session.userId(),
            metadata.requestId(),
            metadata.sourceIp(),
            metadata.userAgentHash()
        );
    }
}
