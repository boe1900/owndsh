package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.domain.RemoteTicket;
import com.owndsh.enterprise.remote.domain.RemoteTicketState;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

public interface RemoteGatewayAuthorizer {
    boolean authorizePeer(RemotePeerIdentity identity, String role, String peerId, String publicKey);

    boolean isPeerActive(RemotePeerIdentity identity, String role, String peerId, String publicKey);

    Optional<RemoteTicketState> consumeTicket(
        String ticket, String linkId, String deviceId, String controllerId,
        String controllerPublicKey, RemotePeerIdentity identity
    );

    default boolean relayOnly() { return false; }

    default List<RemoteTicket.IceServer> iceServers(RemoteTicketState ticket) { return List.of(); }

    boolean isLinkActive(String linkId);

    boolean isLeaseActive(String linkId, String leaseId);

    Optional<Instant> acquireLease(String linkId, String leaseId, int ttlSeconds);

    default Optional<RemoteTicketState> resumeGrant(String linkId, String leaseId, String deviceId, String hostKey,
        String controllerId, String controllerKey, RemotePeerIdentity identity) { return Optional.empty(); }

    default Optional<Instant> rotateLease(RemoteTicketState grant, String leaseId, String nextLeaseId, int ttlSeconds) {
        return Optional.empty();
    }

    default void detachLease(String linkId, String leaseId) {}

    // Data and control sockets must already be bound to these exact identities.
    // Implementations can check both devices in a single consistent snapshot.
    record RelayAccess(RemoteTicketState grant, RemotePeerIdentity host, RemotePeerIdentity controller) {}

    default boolean pendingRelay(RelayAccess access) {
        var grant = access.grant();
        return isPeerActive(access.host(), "host", grant.deviceId(), grant.hostPublicKey())
            && isPeerActive(access.controller(), "controller", grant.controllerDeviceId(), grant.controllerPublicKey())
            && isLinkActive(grant.linkId());
    }

    default Optional<Instant> acquireRelayLease(RelayAccess access, String leaseId, int ttlSeconds) {
        return pendingRelay(access) ? acquireLease(access.grant().linkId(), leaseId, ttlSeconds) : Optional.empty();
    }

    default long relayLifetime(RelayAccess access) { return 0; }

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
