/**
 * [INPUT]: 依赖 RemoteControlService 的数据库/Redis 编排和 Gateway 的 Peer 身份。
 * [OUTPUT]: 将 Gateway 的 Peer、租约、presence 确认、连接替换和链路生命周期委派给授权编排与审计。
 * [POS]: remote/application 与 Netty gateway 之间的唯一 adapter，保持 handler 无业务依赖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.application.RemoteControlService;
import com.owndsh.enterprise.remote.domain.RemoteTicketState;
import com.owndsh.enterprise.remote.persistence.RemoteAuditTrail.Action;

import java.time.Instant;
import java.util.Objects;
import java.util.Optional;

public final class RemoteControlGatewayAuthorizer implements RemoteGatewayAuthorizer {
    private final RemoteControlService service;

    public RemoteControlGatewayAuthorizer(RemoteControlService service) {
        this.service = Objects.requireNonNull(service, "service");
    }

    @Override
    public boolean authorizePeer(RemotePeerIdentity identity, String role, String peerId, String publicKey) {
        return service.authorizePeer(identity, role, peerId, publicKey);
    }

    @Override
    public boolean isPeerActive(RemotePeerIdentity identity, String role, String peerId, String publicKey) {
        return service.isPeerActive(identity, role, peerId, publicKey);
    }

    @Override public boolean isLinkActive(String linkId) { return service.isLinkActive(linkId); }
    @Override public boolean isLeaseActive(String linkId, String leaseId) { return service.isLeaseActive(linkId, leaseId); }

    @Override
    public Optional<RemoteTicketState> consumeTicket(String ticket, String linkId, String deviceId, String controllerId, String controllerPublicKey, RemotePeerIdentity identity) {
        return service.consumeTicket(ticket, linkId, deviceId, controllerId, controllerPublicKey, identity);
    }

    @Override public Optional<Instant> acquireLease(String linkId, String leaseId, int ttlSeconds) { return service.acquireLease(linkId, leaseId, ttlSeconds); }
    @Override public boolean renewLease(String linkId, String leaseId, int ttlSeconds) { return service.renewLease(linkId, leaseId, ttlSeconds); }
    @Override public void releaseLease(String linkId, String leaseId) { service.releaseLease(linkId, leaseId); }
    @Override public void revokeLink(String linkId) { service.revokeLink(linkId); }
    @Override
    public boolean onPresence(String deviceId, String publicKey, String state, boolean remoteEnabled, String capabilities, long lastSeenAt) {
        return service.updatePresence(deviceId, publicKey, state, remoteEnabled, capabilities, lastSeenAt);
    }

    @Override
    public void onPeerClosed(String role, String peerId, boolean replaced) {
        if ("host".equals(role)) service.removePresence(peerId, replaced);
    }

    @Override public void onLinkEstablished(String tenantId, String deviceId, String linkId) {
        service.audit(Action.LINK_ESTABLISHED, tenantId, deviceId, linkId, null);
    }

    @Override public void onLinkClosed(String tenantId, String deviceId, String linkId, boolean takenOver) {
        service.audit(takenOver ? Action.LINK_TAKEN_OVER : Action.LINK_CLOSED, tenantId, deviceId, linkId, null);
    }
}
