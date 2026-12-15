package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.application.RemoteControlService;
import com.owndsh.enterprise.remote.domain.RemoteTicket;
import com.owndsh.enterprise.remote.domain.RemoteTicketState;
import com.owndsh.enterprise.remote.persistence.RemoteAuditTrail.Action;

import java.time.Instant;
import java.util.List;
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

    @Override public boolean relayOnly() { return service.relayOnly(); }

    @Override public List<RemoteTicket.IceServer> iceServers(RemoteTicketState ticket) {
        return service.iceServers(ticket.linkId(), ticket.expiresAt());
    }

    @Override public boolean isLinkActive(String linkId) { return service.isLinkActive(linkId); }
    @Override public boolean isLeaseActive(String linkId, String leaseId) { return service.isLeaseActive(linkId, leaseId); }

    @Override
    public Optional<RemoteTicketState> consumeTicket(String ticket, String linkId, String deviceId, String controllerId, String controllerPublicKey, RemotePeerIdentity identity) {
        return service.consumeTicket(ticket, linkId, deviceId, controllerId, controllerPublicKey, identity);
    }

    @Override public Optional<Instant> acquireLease(String linkId, String leaseId, int ttlSeconds) { return service.acquireLease(linkId, leaseId, ttlSeconds); }
    @Override
    public Optional<RemoteTicketState> resumeGrant(String linkId, String leaseId, String deviceId, String hostKey,
        String controllerId, String controllerKey, RemotePeerIdentity identity) {
        return service.resumeGrant(linkId, leaseId, deviceId, hostKey, controllerId, controllerKey, identity);
    }

    @Override
    public Optional<Instant> rotateLease(RemoteTicketState grant, String leaseId, String nextLeaseId, int ttlSeconds) {
        return service.rotateLease(grant, leaseId, nextLeaseId, ttlSeconds);
    }

    @Override public void detachLease(String linkId, String leaseId) { service.detachLease(linkId, leaseId); }
    @Override public boolean pendingRelay(RelayAccess access) { return service.pendingRelay(access); }
    @Override public Optional<Instant> acquireRelayLease(RelayAccess access, String leaseId, int ttlSeconds) {
        return service.acquireRelayLease(access, leaseId, ttlSeconds);
    }
    @Override public long relayLifetime(RelayAccess access) { return service.relayLifetime(access); }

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
