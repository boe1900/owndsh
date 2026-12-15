package com.owndsh.enterprise.remote.domain;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.time.Instant;
import java.util.List;

public record RemoteTicket(
    String ticket,
    String linkId,
    String deviceId,
    Instant expiresAt,
    List<IceServer> iceServers
) {
    public RemoteTicket {
        iceServers = List.copyOf(iceServers);
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record IceServer(List<String> urls, String username, String credential) {
        public IceServer {
            urls = List.copyOf(urls);
            if (urls.isEmpty()) throw new IllegalArgumentException("ICE server urls are required");
        }
    }
}
