package com.owndsh.enterprise.auth.web;

/**
 * 已删除资源视图。
 */
public record DeletedResourceView(String id, boolean deleted) {
    public static DeletedResourceView of(long id) {
        return new DeletedResourceView(Long.toString(id), true);
    }
}
