package com.owndsh.enterprise.skill.web;

import com.owndsh.enterprise.skill.application.SkillSourceClient;

public record SkillSourceImportRequest(String repositoryUrl, String revision,
    String visibility, Long credentialId, String releaseNotes) {
    public SkillSourceClient.Source source() {
        return new SkillSourceClient.Source(repositoryUrl, revision);
    }
}
