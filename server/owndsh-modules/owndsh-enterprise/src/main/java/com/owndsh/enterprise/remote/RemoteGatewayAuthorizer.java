/**
 * [INPUT]: 接收已经通过 WebSocket Upgrade 的 Peer、一次性 ticket 和 lease 操作。
 * [OUTPUT]: 提供签票消费、Peer/lease 重验、presence 写入确认、Host 替换或离线与链路审计回调。
 * [POS]: remote transport 与 OwnDsh 身份/Redis 的 DIP 边界；生产 adapter 必须实现 Peer identity 校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.domain.RemoteTicketState;

import java.time.Instant;
import java.util.Optional;

public interface RemoteGatewayAuthorizer {
    boolean authorizePeer(RemotePeerIdentity identity, String role, String peerId, String publicKey);

    boolean isPeerActive(RemotePeerIdentity identity, String role, String peerId, String publicKey);

    Optional<RemoteTicketState> consumeTicket(
        String ticket, String linkId, String deviceId, String controllerId,
        String controllerPublicKey, RemotePeerIdentity identity
    );

    boolean isLinkActive(String linkId);

    boolean isLeaseActive(String linkId, String leaseId);

    Optional<Instant> acquireLease(String linkId, String leaseId, int ttlSeconds);

    boolean renewLease(String linkId, String leaseId, int ttlSeconds);

    void releaseLease(String linkId, String leaseId);

    void revokeLink(String linkId);

    boolean onPresence(String deviceId, String publicKey, String state, boolean remoteEnabled, String capabilities, long lastSeenAt);

    void onPeerClosed(String role, String peerId, boolean replaced);

    default void onLinkEstablished(String tenantId, String deviceId, String linkId) {}

    default void onLinkClosed(String tenantId, String deviceId, String linkId, boolean takenOver) {}

    static RemoteGatewayAuthorizer rejecting() {
        return new RemoteGatewayAuthorizer() {
            @Override public boolean authorizePeer(RemotePeerIdentity identity, String role, String peerId, String publicKey) { return false; }
            @Override public boolean isPeerActive(RemotePeerIdentity identity, String role, String peerId, String publicKey) { return false; }
            @Override public boolean isLinkActive(String linkId) { return false; }
            @Override public boolean isLeaseActive(String linkId, String leaseId) { return false; }

            @Override
            public Optional<RemoteTicketState> consumeTicket(String ticket, String linkId, String deviceId, String controllerId, String controllerPublicKey, RemotePeerIdentity identity) {
                return Optional.empty();
            }

            @Override
            public Optional<Instant> acquireLease(String linkId, String leaseId, int ttlSeconds) {
                return Optional.empty();
            }

            @Override
            public boolean renewLease(String linkId, String leaseId, int ttlSeconds) {
                return false;
            }

            @Override
            public void releaseLease(String linkId, String leaseId) {
            }

            @Override public void revokeLink(String linkId) {}

            @Override public void onPeerClosed(String role, String peerId, boolean replaced) {}

            @Override
            public boolean onPresence(String deviceId, String publicKey, String state, boolean remoteEnabled, String capabilities, long lastSeenAt) {
                return false;
            }
        };
    }
}
