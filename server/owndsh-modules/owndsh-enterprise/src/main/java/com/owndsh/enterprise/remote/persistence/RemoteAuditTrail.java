package com.owndsh.enterprise.remote.persistence;

import org.springframework.jdbc.core.JdbcOperations;

import java.util.function.LongSupplier;

public final class RemoteAuditTrail {
    public enum Action { TICKET_ISSUED, LINK_ESTABLISHED, LINK_CLOSED, LINK_TAKEN_OVER, LEASE_REVOKED }

    private final JdbcOperations jdbc;
    private final LongSupplier ids;

    public RemoteAuditTrail(JdbcOperations jdbc, LongSupplier ids) {
        this.jdbc = jdbc;
        this.ids = ids;
    }

    public void append(Action action, String tenantId, long deviceId, String linkId, String requestId) {
        jdbc.update("""
            insert into ent_remote_audit_event(id, tenant_id, device_id, link_id, action, result, request_id)
            values (?, ?, ?, ?, ?, 'SUCCESS', ?)
            """, ids.getAsLong(), tenantId, deviceId, linkId, action.name(), requestId);
    }
}
