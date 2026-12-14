package com.owndsh.enterprise.common.api;

import java.util.List;
import java.util.Objects;

/**
 * Cursor 分页数据。
 */
public record CursorPageData<T>(List<T> items, CursorPageMetadata page) {
    public CursorPageData {
        items = List.copyOf(Objects.requireNonNull(items, "items"));
        page = Objects.requireNonNull(page, "page");
        if (items.size() > page.limit()) {
            throw new IllegalArgumentException("分页 items 不能超过 limit");
        }
    }
}
