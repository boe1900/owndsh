package com.owndsh.enterprise.model.persistence;

import com.owndsh.enterprise.model.application.BootstrapUser;

import java.util.Optional;

public interface BootstrapUserStore {
    Optional<BootstrapUser> findActive(String tenantId, long userId);
}
