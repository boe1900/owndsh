package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.remote.domain.RemoteTicketState;
import tools.jackson.databind.JsonNode;

import java.time.Instant;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ScheduledFuture;

final class RemoteGatewayLink {
    enum LinkState { RESUMING, CONNECTING, HANDSHAKE_EXCHANGED, LEASED }

    final String linkId;
    final String tenantId;
    final String hostId;
    final String controllerId;
    final Instant ticketExpiresAt;
    final RemoteRelayProof relayProof = new RemoteRelayProof();
    final Map<String, Long> nextSequence = new HashMap<>();
    LinkState state = LinkState.CONNECTING;
    RemoteTicketState ticket;
    Bindings bindings;
    RemoteTicketState resumeGrant;
    String leaseId;
    Instant leaseExpiresAt;
    ScheduledFuture<?> deadlineTask;

    RemoteGatewayLink(String linkId, String tenantId, String hostId, String controllerId, Instant ticketExpiresAt) {
        this.linkId = linkId;
        this.tenantId = tenantId;
        this.hostId = hostId;
        this.controllerId = controllerId;
        this.ticketExpiresAt = ticketExpiresAt;
        nextSequence.put(hostId, 0L);
        nextSequence.put(controllerId, 0L);
    }

    record Bindings(String host, String controller) {
        Bindings() { this(UUID.randomUUID().toString(), UUID.randomUUID().toString()); }
    }

    boolean acceptsBinding(boolean host, String id) {
        return bindings != null && (state == LinkState.HANDSHAKE_EXCHANGED || host && state == LinkState.CONNECTING)
            && (host ? bindings.host() : bindings.controller()).equals(id);
    }

    boolean has(String peerId) { return hostId.equals(peerId) || controllerId.equals(peerId); }
    String otherId(String peerId) { return hostId.equals(peerId) ? controllerId : hostId; }
    Instant deadline() { return state == LinkState.LEASED ? leaseExpiresAt : ticketExpiresAt; }

    boolean staleLease(String peerId, String supplied) {
        return resumeGrant != null && state == LinkState.LEASED && controllerId.equals(peerId)
            && !leaseId.equals(supplied);
    }

    boolean permits(String type, boolean host, JsonNode payload) {
        return switch (type) {
            case "connect.accept" -> host && state == LinkState.CONNECTING && validHandshake(payload, 48);
            case "connect.reject" -> host && (state == LinkState.CONNECTING || state == LinkState.RESUMING);
            case "error" -> true;
            default -> false;
        };
    }

    // Noise IK with empty payloads has fixed message sizes, both multiples of three.
    static boolean validHandshake(JsonNode payload, int size) {
        JsonNode value = payload.path("handshake");
        if (!value.isTextual() || value.asText().length() != size / 3 * 4) return false;
        try { return Base64.getDecoder().decode(value.asText()).length == size; }
        catch (IllegalArgumentException invalid) { return false; }
    }
}
