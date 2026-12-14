package com.owndsh.enterprise.audit;

import tools.jackson.databind.JsonNode;

import java.time.Instant;

public record AuditEventView(
    String id,
    Instant occurredAt,
    AuditActorType actorType,
    String actorId,
    String deviceId,
    AuditAction action,
    String resourceType,
    String resourceId,
    AuditResult result,
    String reasonCode,
    String requestId,
    JsonNode metadata
) {
    static AuditEventView from(AuditEventRecord event) {
        return new AuditEventView(
            Long.toString(event.id()),
            event.occurredAt(),
            event.actorType(),
            text(event.actorId()),
            text(event.deviceId()),
            event.action(),
            event.resourceType(),
            event.resourceId(),
            event.result(),
            event.reasonCode(),
            event.requestId(),
            event.metadata()
        );
    }

    private static String text(Long value) {
        return value == null ? null : Long.toString(value);
    }
}
