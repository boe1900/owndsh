package com.owndsh.enterprise.quota.web;

public record DeletedQuotaPolicyView(String id, boolean deleted) {
    public static DeletedQuotaPolicyView of(long id) {
        if (id <= 0) throw new IllegalArgumentException("id 必须为正数");
        return new DeletedQuotaPolicyView(Long.toString(id), true);
    }
}
