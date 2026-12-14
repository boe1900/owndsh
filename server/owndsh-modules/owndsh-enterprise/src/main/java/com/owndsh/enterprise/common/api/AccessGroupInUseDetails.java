package com.owndsh.enterprise.common.api;

/**
 * 用户组资源占用详情。
 */
public record AccessGroupInUseDetails(
    long modelGrantCount,
    long mcpGrantCount,
    long quotaPolicyCount,
    long externalGroupMappingCount
) {
    public AccessGroupInUseDetails {
        if (modelGrantCount < 0 || mcpGrantCount < 0 || externalGroupMappingCount < 0) {
            throw new IllegalArgumentException("资源占用计数不能为负数");
        }
    }
}
