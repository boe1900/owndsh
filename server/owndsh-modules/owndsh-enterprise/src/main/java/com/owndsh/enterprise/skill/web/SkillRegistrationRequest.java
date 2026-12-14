package com.owndsh.enterprise.skill.web;

import com.owndsh.enterprise.skill.application.SkillCatalogService;

import java.util.List;
import java.util.Objects;

public record SkillRegistrationRequest(
    String name,
    String version,
    String description,
    String license,
    String author,
    boolean userInvocable,
    boolean modelInvocable,
    List<String> categories,
    long artifactSizeBytes,
    String artifactSha256
) {
    public SkillRegistrationRequest {
        categories = List.copyOf(Objects.requireNonNull(categories, "categories"));
    }

    public SkillCatalogService.SkillReleaseDraft draft() {
        return new SkillCatalogService.SkillReleaseDraft(name, version, description, license, author,
            userInvocable, modelInvocable, categories, artifactSizeBytes, artifactSha256);
    }
}
