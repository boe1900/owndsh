package com.owndsh.enterprise.common.api;

/**
 * Cursor 分页元数据。
 */
public record CursorPageMetadata(boolean hasMore, int limit, String nextCursor) {
    public CursorPageMetadata {
        EnterpriseApiValidation.requirePageLimit(limit);
        if (hasMore && (nextCursor == null || nextCursor.isBlank())) {
            throw new IllegalArgumentException("存在下一页时 nextCursor 不能为空");
        }
        if (!hasMore && nextCursor != null) {
            throw new IllegalArgumentException("没有下一页时 nextCursor 必须为空");
        }
    }
}
