package com.owndsh.enterprise.quota.persistence;

import java.util.Optional;

public interface QuotaSubjectStore {
    Optional<QuotaUser> findActiveUser(long userId);

    record QuotaUser(long id, Long departmentId) {
        public QuotaUser {
            if (id <= 0) throw new IllegalArgumentException("userId 必须为正数");
        }
    }
}
