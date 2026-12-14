package com.owndsh.enterprise.remote.web;

import com.owndsh.enterprise.remote.application.RemoteControlService;

import java.time.Instant;

public record RemoteLeaseView(String linkId, String leaseId, Instant expiresAt, String status) {
    public static RemoteLeaseView revoked(RemoteControlService.RemoteLeaseResult value) {
        return new RemoteLeaseView(value.linkId(), value.leaseId(), value.expiresAt(), "REVOKED");
    }
}
