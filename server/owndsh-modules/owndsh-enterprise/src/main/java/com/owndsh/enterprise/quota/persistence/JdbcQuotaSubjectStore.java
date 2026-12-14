package com.owndsh.enterprise.quota.persistence;

import org.springframework.jdbc.core.JdbcOperations;

import java.util.Objects;
import java.util.Optional;

public final class JdbcQuotaSubjectStore implements QuotaSubjectStore {
    private final JdbcOperations jdbc;

    public JdbcQuotaSubjectStore(JdbcOperations jdbc) {
        this.jdbc = Objects.requireNonNull(jdbc, "jdbc");
    }

    @Override
    public Optional<QuotaUser> findActiveUser(long userId) {
        return jdbc.query("""
            select user_id, dept_id from sys_user
             where user_id = ? and status = '0' and del_flag = '0'
            """, (rs, rowNum) -> new QuotaUser(
            rs.getLong("user_id"), rs.getObject("dept_id", Long.class)
        ), userId).stream().findFirst();
    }
}
