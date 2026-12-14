package com.owndsh.enterprise.skill;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "enterprise.skill.artifact")
public final class EnterpriseSkillArtifactProperties {
    private String provider = "SOURCE_ARCHIVE";
    private String root = System.getProperty("java.io.tmpdir") + "/owndsh-skill-artifacts";
    private String gitlabBaseUrl = "";
    private String gitlabProjectId = "";
    private String gitlabDeployToken = "";

    public String getProvider() { return provider; }
    public void setProvider(String provider) { this.provider = provider; }
    public String getRoot() { return root; }
    public void setRoot(String root) { this.root = root; }
    public String getGitlabBaseUrl() { return gitlabBaseUrl; }
    public void setGitlabBaseUrl(String gitlabBaseUrl) { this.gitlabBaseUrl = gitlabBaseUrl; }
    public String getGitlabProjectId() { return gitlabProjectId; }
    public void setGitlabProjectId(String gitlabProjectId) { this.gitlabProjectId = gitlabProjectId; }
    public String getGitlabDeployToken() { return gitlabDeployToken; }
    public void setGitlabDeployToken(String gitlabDeployToken) { this.gitlabDeployToken = gitlabDeployToken; }
}
