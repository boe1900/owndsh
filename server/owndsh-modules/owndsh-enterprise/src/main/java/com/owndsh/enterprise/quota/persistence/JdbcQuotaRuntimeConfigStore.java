package com.owndsh.enterprise.quota.persistence;

import org.springframework.jdbc.core.JdbcOperations;

import java.time.ZoneId;
import java.util.Objects;

public final class JdbcQuotaRuntimeConfigStore implements QuotaRuntimeConfigStore {
    private final JdbcOperations jdbc;

    public JdbcQuotaRuntimeConfigStore(JdbcOperations jdbc) {
        this.jdbc = Objects.requireNonNull(jdbc, "jdbc");
    }

    @Override
    public ZoneId resolveZone(String tenantId, ZoneId configuredZone) {
        Objects.requireNonNull(configuredZone, "configuredZone");
        jdbc.update("""
            insert into ent_quota_runtime_config (tenant_id, deployment_time_zone)
            values (?, ?) on conflict (tenant_id) do nothing
            """, tenantId, configuredZone.getId());
        String persisted = jdbc.queryForObject(
            "select deployment_time_zone from ent_quota_runtime_config where tenant_id = ?",
            String.class, tenantId
        );
        ZoneId resolved = ZoneId.of(Objects.requireNonNull(persisted, "deployment time zone"));
        if (!resolved.equals(configuredZone)) {
            throw new IllegalStateException(
                "ENT_DEPLOYMENT_TIME_ZONE 与已冻结值不一致: configured="
                    + configuredZone.getId() + ", persisted=" + resolved.getId()
            );
        }
        return resolved;
    }
}
