/**
 * [INPUT]: 依赖 PostgreSQL、企业 ID 生成器和 Remote 生命周期事件。
 * [OUTPUT]: 只追加票据、建链、断开、接管与撤租事件，事件只记录关联 ID。
 * [POS]: Remote 的持久化审计边界，写入故障由应用层处理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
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
