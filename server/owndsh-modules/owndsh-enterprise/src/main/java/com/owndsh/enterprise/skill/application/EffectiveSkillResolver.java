package com.owndsh.enterprise.skill.application;

import com.owndsh.enterprise.revision.BootstrapRevisionStore;
import com.owndsh.enterprise.skill.domain.SkillRelease;
import com.owndsh.enterprise.skill.persistence.SkillStore;

import java.util.List;
import java.util.Objects;

public final class EffectiveSkillResolver {
    private final SkillStore skills;
    private final BootstrapRevisionStore revisions;

    public EffectiveSkillResolver(SkillStore skills, BootstrapRevisionStore revisions) {
        this.skills = Objects.requireNonNull(skills, "skills");
        this.revisions = Objects.requireNonNull(revisions, "revisions");
    }

    public ResolvedSkills resolve(String tenantId) {
        return new ResolvedSkills(revisions.current(tenantId), skills.listPublishedReleases(tenantId, 200));
    }

    public record ResolvedSkills(long revision, List<SkillRelease> skills) {
        public ResolvedSkills {
            if (revision < 0) throw new IllegalArgumentException("revision 不能为负数");
            skills = List.copyOf(Objects.requireNonNull(skills, "skills"));
        }
    }
}
