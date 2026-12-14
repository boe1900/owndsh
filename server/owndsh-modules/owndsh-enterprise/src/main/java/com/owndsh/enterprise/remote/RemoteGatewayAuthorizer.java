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
