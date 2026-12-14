package com.owndsh.enterprise.auth.web;

import java.util.List;

public record AccessGroupWriteRequest(String name, List<String> memberIds) {
    public List<Long> parsedMemberIds() {
        if (memberIds == null) throw new IllegalArgumentException("memberIds 不能为空");
        return memberIds.stream().map(AccessGroupWriteRequest::parseId).toList();
    }

    private static long parseId(String value) {
        try {
            long id = Long.parseLong(value);
            if (id <= 0) throw new NumberFormatException("non-positive");
            return id;
        } catch (NumberFormatException exception) {
            throw new IllegalArgumentException("memberId 非法", exception);
        }
    }
}
