package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.RemoteGatewayTransport.Peer;
import com.owndsh.enterprise.remote.RemoteRelayProof.Decision;
import io.netty.channel.Channel;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.Clock;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

final class RemoteGatewayAuthorization {
    private static final Logger LOG = LoggerFactory.getLogger(RemoteGatewayAuthorization.class);
    private final RemoteGateway gateway;
    private final RemoteGatewayTransport transport;
    private final RemoteGatewayAuthorizer authorizer;
    private final Clock clock;
    private final LongSupplier nanos;

    RemoteGatewayAuthorization(RemoteGateway gateway, RemoteGatewayTransport transport,
                               RemoteGatewayAuthorizer authorizer, Clock clock, LongSupplier nanos) {
        this.gateway = gateway;
        this.transport = transport;
        this.authorizer = authorizer;
        this.clock = clock;
        this.nanos = nanos;
    }

    // The caller takes a snapshot under the gateway monitor. Only encrypted
    // frames can reuse a decision. Control and idle checks always read through.
    void relay(LinkCheck check, Peer source, Runnable dispatch) {
        check.link().relayProof.dispatch(gateway, check.host(), check.controller(), check.leaseId(), nanos,
            () -> authorizeLink(check), result -> {
                if (applyAuthorization(check, result)) dispatch.run();
            }, failure -> {
                if (current(check)) unavailable(source, failure);
            });
    }

    void ingress(Peer controller, RemotePipe pipe, boolean binary, Runnable dispatch) {
        RemoteRelayProof proof;
        try (var scope = gateway.locks.peer(controller.peerId())) {
            proof = transport.ingressProof(controller, pipe);
            if (proof == null) return;
        }
        // Never reuse data authorization for a control message.
        var verifier = binary ? proof : new RemoteRelayProof();
        verifier.dispatch(gateway, null, controller, null, nanos,
            () -> authorizedPeer(controller) ? Decision.ALLOWED : new Decision(controller, false), result -> {
                if (transport.ingressProof(controller, pipe) != proof || !transport.open(controller) || !pipe.active()) return;
                if (!result.active()) gateway.closePeer(controller, RemoteProtocol.CLOSE_DEVICE_REVOKED, "session expired");
                else dispatch.run();
            }, failure -> {
                if (transport.ingressProof(controller, pipe) == proof) unavailable(controller, failure);
            });
    }

    private void unavailable(Peer peer, RuntimeException failure) {
        LOG.warn("Remote relay authorization failed type={}", failure == null ? "expired" : failure.getClass().getSimpleName());
        gateway.closePeer(peer, RemoteProtocol.CLOSE_AUTH_UNAVAILABLE, "authorization unavailable");
    }

    boolean activePeer(Peer peer) {
        if (!transport.open(peer)) return false;
        if (!authorizedPeer(peer)) {
            gateway.closePeer(peer, RemoteProtocol.CLOSE_DEVICE_REVOKED, "peer authorization expired");
            return false;
        }
        return true;
    }

    boolean authorizedPeer(Peer peer) {
        if (!gateway.owns(peer)) return false;
        return (peer.inbound() != null ? peer.inbound().active() : sessionActive(peer.channel()))
            && authorizer.isPeerActive(peer.identity(), peer.role(), peer.peerId(), peer.publicKey());
    }

    boolean sessionActive(Channel channel) {
        var active = channel.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).get();
        return active != null && active.getAsBoolean();
    }

    String disconnectCode(RemoteGatewayLink link, Peer lost) {
        // Check before clearing presence. A lost RPC no longer has an open pipe,
        // but the identity bound at ingress must still be authorized.
        if (link.leaseId == null) return "ENT_REMOTE_CLOSED";
        try {
            Peer host = gateway.peer(link.hostId);
            Peer controller = gateway.peer(link.controllerId);
            if (host == null || controller == null || !link.deadline().isAfter(clock.instant())
                || !authorizedPeer(host)
                || !(controller == lost && controller.inbound() != null
                    ? authorizer.isPeerActive(controller.identity(), controller.role(), controller.peerId(), controller.publicKey())
                    : authorizedPeer(controller))
                || !authorizer.isLeaseActive(link.linkId, link.leaseId)) return "ENT_REMOTE_LEASE_EXPIRED";
            return "ENT_REMOTE_NETWORK";
        } catch (RuntimeException exception) {
            LOG.warn("Remote disconnect authorization failed type={}", exception.getClass().getSimpleName());
            return "ENT_REMOTE_CLOSED";
        }
    }

    boolean validateLink(RemoteGatewayLink link) {
        LinkCheck check = linkCheck(link);
        return check != null && applyAuthorization(check, authorizeLink(check));
    }

    LinkCheck linkCheck(RemoteGatewayLink link) {
        Peer host = gateway.peer(link.hostId);
        Peer controller = gateway.peer(link.controllerId);
        if (host == null || controller == null) {
            gateway.closeLink(link, "ENT_REMOTE_UNAVAILABLE");
            return null;
        }
        // The close callback owns disconnect classification, including when an
        // authorization check races channelInactive or gRPC cancellation.
        if (!transport.open(host) || !transport.open(controller)) return null;
        return new LinkCheck(link, host, controller, link.leaseId);
    }

    private Decision authorizeLink(LinkCheck check) {
        if (check.link().bindings != null && check.leaseId() == null) {
            return new Decision(null, gateway.owns(check.host()) && gateway.sessionActive(check.host())
                && gateway.sessionActive(check.controller()) && authorizer.pendingRelay(check.access()));
        }
        if (!authorizedPeer(check.host())) return new Decision(check.host(), false);
        if (!authorizedPeer(check.controller())) return new Decision(check.controller(), false);
        String linkId = check.link().linkId;
        boolean active = (check.link().resumeGrant == null || check.link().resumeGrant.relayOnly() == authorizer.relayOnly())
            && (check.leaseId() == null ? authorizer.isLinkActive(linkId) : authorizer.isLeaseActive(linkId, check.leaseId()));
        return new Decision(null, active);
    }

    private boolean current(LinkCheck check) {
        RemoteGatewayLink link = check.link();
        return gateway.link(link.linkId) == link && Objects.equals(link.leaseId, check.leaseId())
            && gateway.peer(link.hostId) == check.host() && gateway.peer(link.controllerId) == check.controller();
    }

    private boolean applyAuthorization(LinkCheck check, Decision authorization) {
        if (!current(check) || !transport.open(check.host()) || !transport.open(check.controller())) return false;
        if (authorization.unauthorized() != null) {
            gateway.closePeer(authorization.unauthorized(), RemoteProtocol.CLOSE_DEVICE_REVOKED, "peer authorization expired");
            return false;
        }
        RemoteGatewayLink link = check.link();
        if (!authorization.active() || !link.deadline().isAfter(clock.instant())) {
            gateway.closeLink(link, "ENT_REMOTE_LEASE_EXPIRED");
            return false;
        }
        return true;
    }

    void scheduleCheck(Peer peer) {
        if (gateway.peer(peer.peerId()) != peer) return;
        peer.executor().schedule(() -> checkPeer(peer), 1, TimeUnit.SECONDS);
    }

    private void checkPeer(Peer peer) {
        LinkCheck check;
        try (var scope = gateway.locks.peer(peer.peerId())) {
            if (gateway.peer(peer.peerId()) != peer) return;
            RemoteGatewayLink link = "controller".equals(peer.role()) ? gateway.linkFor(peer.peerId()) : null;
            check = link == null ? null : linkCheck(link);
        }
        try {
            if (check != null) {
                Decision authorization = authorizeLink(check);
                try (var scope = gateway.locks.peer(peer.peerId())) {
                    applyAuthorization(check, authorization);
                    scheduleCheck(peer);
                }
            } else {
                boolean authorized = authorizedPeer(peer);
                try (var scope = gateway.locks.peer(peer.peerId())) {
                    if (gateway.peer(peer.peerId()) != peer) return;
                    if (!transport.open(peer)) return;
                    if (authorized) scheduleCheck(peer);
                    else gateway.closePeer(peer, RemoteProtocol.CLOSE_DEVICE_REVOKED, "peer authorization expired");
                }
            }
        } catch (RuntimeException exception) {
            try (var scope = gateway.locks.peer(peer.peerId())) {
                if (gateway.peer(peer.peerId()) != peer) return;
                if (check == null || current(check)) gateway.closePeer(peer, RemoteProtocol.CLOSE_AUTH_UNAVAILABLE, "authorization unavailable");
                else scheduleCheck(peer);
            }
        }
    }

    record LinkCheck(RemoteGatewayLink link, Peer host, Peer controller, String leaseId) {
        RemoteGatewayAuthorizer.RelayAccess access() {
            return new RemoteGatewayAuthorizer.RelayAccess(link.ticket, host.identity(), controller.identity());
        }
    }
}
