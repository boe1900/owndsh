package com.owndsh.enterprise.skill.application;

import java.util.Objects;
import java.net.URI;

public final class SkillImportService {
    private final SkillSourceClient sources;
    private final SkillArchiveValidator validator;
    private final SkillArtifactStore artifacts;
    private final SkillCatalogService catalog;
    private final SkillSourceCredentialService credentials;

    public SkillImportService(SkillSourceClient sources, SkillArchiveValidator validator,
        SkillArtifactStore artifacts, SkillCatalogService catalog) {
        this(sources, validator, artifacts, catalog, null);
    }

    public SkillImportService(SkillSourceClient sources, SkillArchiveValidator validator,
        SkillArtifactStore artifacts, SkillCatalogService catalog, SkillSourceCredentialService credentials) {
        this.sources = Objects.requireNonNull(sources, "sources");
        this.validator = Objects.requireNonNull(validator, "validator");
        this.artifacts = Objects.requireNonNull(artifacts, "artifacts");
        this.catalog = Objects.requireNonNull(catalog, "catalog");
        this.credentials = credentials;
    }

    public ImportResult importDraft(SkillMutationContext context, SkillSourceClient.Source source) {
        return importDraft(context, source, null, "");
    }

    public ImportResult importDraft(SkillMutationContext context, SkillSourceClient.Source source,
        Long credentialId, String releaseNotes) {
        char[] secret = credentials == null ? null : credentials.secret(context.tenantId(), credentialId, source.repositoryUrl());
        SkillSourceClient.FetchedArchive fetched;
        try {
            fetched = sources.fetch(source, secret);
        } finally {
            if (secret != null) java.util.Arrays.fill(secret, '\0');
        }
        SkillArchiveValidator.ValidatedSkill validated = validator.validate(
            new java.io.ByteArrayInputStream(fetched.archive()));
        SkillArtifactStore.ArtifactCoordinate coordinate = new SkillArtifactStore.ArtifactCoordinate(
            validated.name(), validated.version(), fetched.resolvedCommit());
        if (!"SOURCE_ARCHIVE".equalsIgnoreCase(artifacts.provider())) {
            artifacts.putIfAbsent(validated.sha256(), validated.archive(), coordinate);
        }
        SkillCatalogService.RegistrationResult registration = catalog.register(context,
            new SkillCatalogService.SkillReleaseDraft(validated.name(), validated.version(), validated.description(),
                validated.license(), validated.author(), validated.userInvocable(), validated.modelInvocable(),
                validated.categories(), validated.archive().length, validated.sha256(), sourceType(source.repositoryUrl()),
                source.repositoryUrl(), fetched.resolvedCommit(), artifacts.provider(),
                artifacts.artifactRef(coordinate, validated.sha256()), credentialId,
                releaseNotes == null ? "" : releaseNotes.trim()));
        return new ImportResult(fetched.resolvedCommit(), registration);
    }

    private static String sourceType(String repositoryUrl) {
        String host = URI.create(repositoryUrl).getHost();
        return "github.com".equalsIgnoreCase(host) ? "GITHUB" : "GITLAB";
    }

    public record ImportResult(String resolvedCommit, SkillCatalogService.RegistrationResult registration) {
        public ImportResult {
            Objects.requireNonNull(resolvedCommit, "resolvedCommit");
            Objects.requireNonNull(registration, "registration");
        }
    }
}
