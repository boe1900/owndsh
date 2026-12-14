package com.owndsh.enterprise.skill.persistence;

import com.owndsh.enterprise.skill.domain.SkillSourceCredential;

import java.util.List;
import java.util.Optional;

public interface SkillSourceCredentialStore {
    List<SkillSourceCredential> list(String tenantId);
    Optional<SkillSourceCredential> find(String tenantId, long id);
    void insert(SkillSourceCredential credential, long createdBy);
    boolean update(SkillSourceCredential credential, long expectedRevision);
    boolean updateStatus(String tenantId, long id, SkillSourceCredential.Status status, long expectedRevision);
}
