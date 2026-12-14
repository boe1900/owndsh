package com.owndsh.enterprise.model.web;

public record DeletedModelResourceView(String id, boolean deleted) {
    public static DeletedModelResourceView of(long id) {
        return new DeletedModelResourceView(Long.toString(id), true);
    }
}
