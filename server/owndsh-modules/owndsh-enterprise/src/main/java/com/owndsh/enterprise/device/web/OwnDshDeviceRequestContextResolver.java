package com.owndsh.enterprise.device.web;

import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.enterprise.auth.EnterpriseIdentityProperties;
import com.owndsh.enterprise.auth.application.PlatformSession;
import com.owndsh.enterprise.auth.application.PlatformSessionGateway;
import com.owndsh.enterprise.auth.application.PlatformSessionRevokedException;
import com.owndsh.enterprise.common.api.EnterpriseRequestMetadata;
import com.owndsh.enterprise.device.application.DeviceAccessException;
import com.owndsh.enterprise.device.application.DeviceCallContext;
import org.springframework.stereotype.Component;

import java.util.Objects;

@Component
public final class OwnDshDeviceRequestContextResolver implements DeviceRequestContextResolver {
    private final String tenantId;
    private final PlatformSessionGateway sessions;

    public OwnDshDeviceRequestContextResolver(
        EnterpriseIdentityProperties properties,
        PlatformSessionGateway sessions
    ) {
        this.tenantId = Objects.requireNonNull(properties.getTenantId(), "enterprise.tenant-id");
        this.sessions = Objects.requireNonNull(sessions, "sessions");
    }

    @Override
    public DeviceCallContext resolve(HttpServletRequest request) {
        EnterpriseRequestMetadata metadata = EnterpriseRequestMetadata.from(request);
        try {
            return context(metadata, sessions.current());
        } catch (PlatformSessionRevokedException exception) {
            throw new DeviceAccessException("ENT_DEVICE_REVOKED");
        }
    }

    private DeviceCallContext context(
        EnterpriseRequestMetadata metadata,
        PlatformSession session
    ) {
        return new DeviceCallContext(
            tenantId,
            session,
            metadata.requestId(),
            metadata.sourceIp(),
            metadata.userAgentHash()
        );
    }
}
