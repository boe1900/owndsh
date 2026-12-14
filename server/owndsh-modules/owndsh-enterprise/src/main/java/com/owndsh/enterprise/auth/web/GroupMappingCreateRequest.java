package com.owndsh.enterprise.auth.web;

/**
 * 外部组映射创建请求。
 */
public record GroupMappingCreateRequest(String sourceId, String externalGroup, String accessGroupId) {
    public long parsedSourceId() {
        return positive(sourceId, "sourceId");
    }

    public long parsedAccessGroupId() {
        return positive(accessGroupId, "accessGroupId");
    }

    private static long positive(String value, String name) {
        try {
            long parsed = Long.parseLong(value);
            if (parsed <= 0) throw new NumberFormatException("non-positive");
            return parsed;
        } catch (RuntimeException exception) {
            throw new IllegalArgumentException(name + " 非法", exception);
        }
    }
}
