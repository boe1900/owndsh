package com.owndsh.enterprise.auth.web;

import com.owndsh.enterprise.auth.domain.ExternalGroupMapping;

/**
 * 外部组映射管理视图。
 */
public record GroupMappingView(
    String id,
    String sourceId,
    String externalGroup,
    String accessGroupId,
    long revision
) {
    public static GroupMappingView from(ExternalGroupMapping mapping) {
        return new GroupMappingView(
            Long.toString(mapping.id()),
            Long.toString(mapping.sourceId()),
            mapping.externalGroup(),
            Long.toString(mapping.accessGroupId()),
            mapping.revision()
        );
    }
}
