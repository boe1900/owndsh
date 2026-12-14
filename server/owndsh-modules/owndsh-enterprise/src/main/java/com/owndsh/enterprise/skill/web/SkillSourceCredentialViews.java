package com.owndsh.enterprise.skill.web;

import com.owndsh.enterprise.skill.domain.SkillSourceCredential;

public final class SkillSourceCredentialViews {
    private SkillSourceCredentialViews() {}

    public static View view(SkillSourceCredential value) {
        return new View(Long.toString(value.id()), value.name(), value.tokenHint(), value.status().name(), value.revision());
    }

    public record View(String id, String name, String tokenHint, String status, long revision) {}
}
