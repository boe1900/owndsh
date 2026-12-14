package com.owndsh.enterprise.quota.domain;

public record QuotaPolicySubject(long subjectId, String subjectName) {
    public QuotaPolicySubject {
        if (subjectId <= 0) {
            throw new IllegalArgumentException("subjectId 必须为正数");
        }
        if (subjectName == null || subjectName.isBlank() || subjectName.length() > 120) {
            throw new IllegalArgumentException("subjectName 非法");
        }
    }
}
