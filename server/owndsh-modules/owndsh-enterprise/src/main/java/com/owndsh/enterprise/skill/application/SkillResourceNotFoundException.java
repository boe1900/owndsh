package com.owndsh.enterprise.skill.application;

public final class SkillResourceNotFoundException extends RuntimeException {
    public SkillResourceNotFoundException() {
        super("skill resource not found");
    }
}
