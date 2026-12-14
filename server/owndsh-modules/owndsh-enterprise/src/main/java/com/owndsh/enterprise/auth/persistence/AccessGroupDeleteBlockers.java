package com.owndsh.enterprise.auth.persistence;

/**
 * 用户组删除阻塞项。
 */
public record AccessGroupDeleteBlockers(
    long modelGrantCount,
    long mcpGrantCount,
    long quotaPolicyCount,
    long externalGroupMappingCount
) {
    public AccessGroupDeleteBlockers {
        if (modelGrantCount < 0 || mcpGrantCount < 0 || quotaPolicyCount < 0 || externalGroupMappingCount < 0) {
            throw new IllegalArgumentException("删除阻塞计数不能为负数");
        }
    }

    public boolean isEmpty() {
        return modelGrantCount == 0 && mcpGrantCount == 0 && quotaPolicyCount == 0 && externalGroupMappingCount == 0;
    }
}
