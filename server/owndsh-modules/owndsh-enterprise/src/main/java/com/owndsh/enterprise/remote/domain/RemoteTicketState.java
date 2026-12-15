package com.owndsh.enterprise.remote.domain;

import java.time.Instant;
import java.util.List;

public record RemoteTicketState(
    String tenantId,
    long actorId,
    String deviceId,
    String linkId,
    String controllerDeviceId,
    String controllerPublicKey,
    String controllerInstallationId,
    String hostPublicKey,
    List<String> requestedCapabilities,
    Instant expiresAt,
    ControllerKind controllerKind,
    String controllerSessionId,
    Boolean relayOnly
) {
    public RemoteTicketState {
        relayOnly = Boolean.TRUE.equals(relayOnly);
        requestedCapabilities = List.copyOf(requestedCapabilities);
        controllerKind = controllerKind == null ? ControllerKind.HARNESS : controllerKind;
        if (controllerKind == ControllerKind.CONSOLE
            && (controllerInstallationId != null || controllerSessionId == null || controllerSessionId.isBlank())) {
            throw new IllegalArgumentException("Console ticket 必须只绑定浏览器登录会话");
        }
        if (controllerKind == ControllerKind.HARNESS && controllerSessionId != null) {
            throw new IllegalArgumentException("Harness ticket 不能绑定浏览器登录会话");
        }
    }

    public RemoteTicketState(String tenantId, long actorId, String deviceId, String linkId, String controllerDeviceId,
        String controllerPublicKey, String controllerInstallationId, String hostPublicKey,
        List<String> requestedCapabilities, Instant expiresAt) {
        this(tenantId, actorId, deviceId, linkId, controllerDeviceId, controllerPublicKey, controllerInstallationId,
            hostPublicKey, requestedCapabilities, expiresAt, ControllerKind.HARNESS, null, false);
    }

    public enum ControllerKind { HARNESS, CONSOLE }
}
