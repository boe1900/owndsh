package com.owndsh.enterprise.remote.persistence;

import com.owndsh.enterprise.remote.domain.RemoteDeviceSnapshot;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface RemoteDeviceStore {
    List<RemoteDeviceSnapshot> list(String tenantId, long afterId, int limit, Instant now);

    List<RemoteDeviceSnapshot> listOwned(String tenantId, long userId, UUID excludedInstallation, long afterId, int limit, Instant now);

    Optional<RemoteDeviceSnapshot> findByInstallation(String tenantId, long userId, UUID installationId, Instant now);

    boolean matchesActiveHost(String tenantId, long userId, UUID installationId, long deviceId, String publicKey);

    Optional<String> identityPublicKey(String tenantId, long deviceId);

    boolean pinIdentityPublicKey(String tenantId, long userId, UUID installationId, long deviceId, String publicKey);

    Optional<RemoteDeviceSnapshot> find(String tenantId, long deviceId, Instant now);

    Optional<RemoteDeviceSnapshot> findAuthorizedTarget(String tenantId, long userId, long deviceId, String publicKey, UUID source, Instant now);

    Optional<RemoteDeviceSnapshot> findByDeviceId(long deviceId, Instant now);

    void markOffline(long deviceId);

    void updatePresence(
        String tenantId,
        long deviceId,
        String state,
        boolean remoteEnabled,
        List<String> capabilities,
        List<String> transports,
        Instant lastSeenAt
    );
}
