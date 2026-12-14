package com.owndsh.enterprise.auth.domain;

import java.util.Objects;

/**
 * 外部组到部门映射。
 */
public record ExternalGroupMapping(
    long id,
    String tenantId,
    long sourceId,
    String externalGroup,
    long accessGroupId,
    long revision
) {
    public ExternalGroupMapping {
        if (id <= 0 || sourceId <= 0 || accessGroupId <= 0) {
            throw new IllegalArgumentException("映射 ID 必须为正数");
        }
        Objects.requireNonNull(tenantId, "tenantId");
        Objects.requireNonNull(externalGroup, "externalGroup");
        if (tenantId.isBlank() || externalGroup.isBlank() || externalGroup.length() > 512) {
            throw new IllegalArgumentException("组映射字段非法");
        }
        if (revision < 0) throw new IllegalArgumentException("revision 不能为负数");
    }
}
