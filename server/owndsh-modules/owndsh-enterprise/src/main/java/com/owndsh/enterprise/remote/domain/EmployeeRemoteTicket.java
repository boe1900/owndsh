package com.owndsh.enterprise.remote.domain;

import java.time.Instant;
import java.util.List;

public record EmployeeRemoteTicket(
    String ticket,
    String linkId,
    String deviceId,
    Instant expiresAt,
    List<RemoteTicket.IceServer> iceServers,
    String hostPublicKey
) {
    public static EmployeeRemoteTicket from(RemoteTicket ticket, String hostPublicKey) {
        return new EmployeeRemoteTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), ticket.expiresAt(), ticket.iceServers(), hostPublicKey);
    }
}
