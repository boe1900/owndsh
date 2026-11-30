/**
 * [INPUT]: 接收租户、keyset cursor 和当前时间，读取 ent_device 与 Remote 配置快照。
 * [OUTPUT]: 提供设备目录、在线和离线状态及 Host 身份原子 pin 与重验，屏蔽 JDBC 行结构。
 * [POS]: remote/persistence 的 DIP 边界，授权编排不依赖 JDBC 行结构。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
package com.owndsh.enterprise.remote.persistence;

import com.owndsh.enterprise.remote.domain.RemoteDeviceSnapshot;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface RemoteDeviceStore {
    List<RemoteDeviceSnapshot> list(String tenantId, long afterId, int limit, Instant now);

    List<RemoteDeviceSnapshot> listOwned(String tenantId, long userId, UUID excludedInstallation, long afterId, int limit, Instant now);

    Optional<RemoteDeviceSnapshot> findByInstallation(String tenantId, UUID installationId, Instant now);

    boolean matchesActiveHost(String tenantId, long userId, UUID installationId, long deviceId, String publicKey);

    Optional<String> identityPublicKey(String tenantId, long deviceId);

    boolean pinIdentityPublicKey(String tenantId, long userId, UUID installationId, long deviceId, String publicKey);

    Optional<RemoteDeviceSnapshot> find(String tenantId, long deviceId, Instant now);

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
