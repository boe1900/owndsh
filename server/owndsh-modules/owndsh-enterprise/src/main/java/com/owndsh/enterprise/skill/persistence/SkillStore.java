package com.owndsh.enterprise.skill.persistence;

import com.owndsh.enterprise.skill.domain.SkillRelease;

import java.util.List;
import java.util.Optional;

public interface SkillStore {
    List<SkillRelease> listReleases(String tenantId, long afterId, int limit);

    List<SkillRelease> listPublishedReleases(String tenantId, int limit);

    Optional<SkillRelease> findRelease(String tenantId, long releaseId);

    Optional<SkillRelease> findRelease(String tenantId, String name, String version);

    boolean transitionRelease(String tenantId, long releaseId, SkillRelease.Status from,
        SkillRelease.Status to, long expectedRevision);

    void insertRelease(SkillRelease release, long createdBy);
}
