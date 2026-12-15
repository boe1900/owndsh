package com.owndsh.enterprise.device.persistence;

import com.owndsh.enterprise.device.application.DeviceEnrollment;
import com.owndsh.enterprise.device.application.DeviceHeartbeat;
import com.owndsh.enterprise.device.domain.EnterpriseDevice;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface DeviceStore {
    Optional<EnterpriseDevice> findByInstallation(String tenantId, long userId, UUID installationId);

    Optional<EnterpriseDevice> findById(String tenantId, long deviceId);

    List<EnterpriseDevice> list(String tenantId, long afterId, int limit);

    boolean hasOtherOwner(String tenantId, long userId, UUID installationId);

    boolean insert(long id, String tenantId, long userId, DeviceEnrollment enrollment, Instant seenAt);

    boolean updateEnrollment(
        String tenantId,
        UUID installationId,
        long userId,
        DeviceEnrollment enrollment,
        Instant seenAt
    );

    HeartbeatResult heartbeat(
        String tenantId,
        UUID installationId,
        long userId,
        DeviceHeartbeat heartbeat,
        Instant seenAt
    );

    boolean revoke(String tenantId, long deviceId, long expectedRevision, Instant revokedAt);

    record HeartbeatResult(boolean updated, boolean auditDue) {
        public HeartbeatResult {
            if (!updated && auditDue) throw new IllegalArgumentException("未更新的 heartbeat 不能触发审计");
        }
    }
}
