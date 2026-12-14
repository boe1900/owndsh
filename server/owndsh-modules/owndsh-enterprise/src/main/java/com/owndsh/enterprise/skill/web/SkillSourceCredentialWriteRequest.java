package com.owndsh.enterprise.skill.web;

import com.owndsh.enterprise.skill.application.SkillSourceCredentialService;

import java.util.Arrays;

public record SkillSourceCredentialWriteRequest(
    String name,
    char[] token
) implements AutoCloseable {
    public SkillSourceCredentialWriteRequest {
        token = token == null ? null : token.clone();
    }

    public SkillSourceCredentialService.CredentialInput input() {
        return new SkillSourceCredentialService.CredentialInput(name, token);
    }

    @Override
    public void close() {
        if (token != null) Arrays.fill(token, '\0');
    }

    @Override
    public String toString() {
        return "SkillSourceCredentialWriteRequest[token=[REDACTED]]";
    }
}
