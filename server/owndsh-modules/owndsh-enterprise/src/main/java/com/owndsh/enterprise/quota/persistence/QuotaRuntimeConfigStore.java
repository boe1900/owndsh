package com.owndsh.enterprise.quota.persistence;

import java.time.ZoneId;

public interface QuotaRuntimeConfigStore {
    ZoneId resolveZone(String tenantId, ZoneId configuredZone);
}
