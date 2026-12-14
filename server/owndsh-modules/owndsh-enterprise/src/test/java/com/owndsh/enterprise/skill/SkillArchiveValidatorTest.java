package com.owndsh.enterprise.skill;

import com.owndsh.enterprise.skill.application.HttpSkillSourceClient;
import com.owndsh.enterprise.skill.application.SkillArchiveValidator;
import com.owndsh.enterprise.skill.application.SkillSourceClient;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Tag("dev")
class SkillArchiveValidatorTest {
    private final SkillArchiveValidator validator = new SkillArchiveValidator();

    @Test
    void normalizesRepositoryArchiveAndKeepsInvocationPolicy() {
        byte[] archive = zip(
            "repo-abc123/skills/code-review/SKILL.md",
            "---\nname: code-review\nversion: 1.2.3\ndescription: Review code\nauthor: OwnDsh\n" +
                "category: engineering\ndisable-model-invocation: true\nuser-invocable: true\n---\n\nbody\n",
            "repo-abc123/skills/code-review/references/checklist.md", "check"
        );

        SkillArchiveValidator.ValidatedSkill result = validator.validate(
            new ByteArrayInputStream(archive));

        assertThat(result.name()).isEqualTo("code-review");
        assertThat(result.version()).isEqualTo("1.2.3");
        assertThat(result.categories()).containsExactly("engineering");
        assertThat(result.userInvocable()).isTrue();
        assertThat(result.modelInvocable()).isFalse();
        assertThat(result.archive()).isNotEqualTo(archive);
        assertThat(result.sha256()).hasSize(64).matches("[0-9a-f]{64}");
    }

    @Test
    void matchesDshInvocationFlagsAndMultilineDescriptions() {
        var result = validator.validate(new ByteArrayInputStream(zip("SKILL.md", """
            ---
            name: code-review
            version: 1.2.3
            description: >-
              Review
              code
            author: OwnDsh
            categories: [dev, code]
            user-invocable: "OFF"
            disable-model-invocation: 1
            ---
            """)));
        assertThat(result.description()).isEqualTo("Review code");
        assertThat(result.categories()).containsExactly("dev", "code");
        assertThat(result.userInvocable()).isFalse();
        assertThat(result.modelInvocable()).isFalse();
    }

    @Test
    void rejectsFrontmatterThatDshIgnores() {
        for (String fields : new String[] {
            "description_zh: 文档", "description: 42", "description: ok\nuserInvocable: true",
            "description: ok\nmodelInvocable: false", "description: ok\n'disableModelInvocation': false",
            "description: ok\nuser-invocable: maybe", "description: ok\ndisable-model-invocation: [1]",
            "description: ok\ndisable-model-invocation: null", "description: ok\ndescription: duplicate"
        }) {
            String content = "---\nname: code-review\nversion: 1.0.0\nauthor: OwnDsh\n" + fields + "\n---\n";
            assertThatThrownBy(() -> validator.validate(new ByteArrayInputStream(zip("SKILL.md", content))))
                .as(fields).isInstanceOf(SkillArchiveValidator.SkillArchiveException.class);
        }
    }

    @Test
    void rejectsTraversal() {
        assertThatThrownBy(() -> validator.validate(new ByteArrayInputStream(zip(
            "repo/skill/SKILL.md", "---\nname: another\nversion: 1.0.0\ndescription: x\nauthor: y\n---\n",
            "repo/../outside.txt", "bad"
        ))))
            .isInstanceOf(SkillArchiveValidator.SkillArchiveException.class);
    }

    @Test
    void rejectsMissingRequiredFrontmatter() {
        assertThatThrownBy(() -> validator.validate(new ByteArrayInputStream(zip(
            "repo/code-review/SKILL.md", "---\nname: code-review\ndescription: x\n---\n"
        ))))
            .isInstanceOf(SkillArchiveValidator.SkillArchiveException.class)
            .hasMessageContaining("version");
    }

    @Test
    void rejectsTruncatedZipBeforeParsingCentralDirectory() {
        assertThatThrownBy(() -> validator.validate(
            new ByteArrayInputStream(new byte[] {0x50, 0x4b, 0x03})))
            .isInstanceOf(SkillArchiveValidator.SkillArchiveException.class)
            .hasMessageContaining("central directory");
    }

    @Test
    void rejectsRepositoriesContainingMultipleSkills() {
        assertThatThrownBy(() -> validator.validate(new ByteArrayInputStream(zip(
            "repo/code-review/SKILL.md", "---\nname: code-review\nversion: 1.0.0\ndescription: x\nauthor: y\n---\n",
            "repo/other-skill/SKILL.md", "---\nname: other-skill\nversion: 1.0.0\ndescription: y\nauthor: y\n---\n"
        ))))
            .isInstanceOf(SkillArchiveValidator.SkillArchiveException.class)
            .hasMessageContaining("唯一");
    }

    @Test
    void acceptsSkillAtRepositoryRoot() {
        SkillArchiveValidator.ValidatedSkill result = validator.validate(new ByteArrayInputStream(zip(
            "SKILL.md", "---\nname: code-review\nversion: 1.0.0\ndescription: x\nauthor: y\n---\n",
            "README.md", "read me"
        )));

        assertThat(result.name()).isEqualTo("code-review");
        assertThat(result.archive()).isNotEmpty();
    }

    @Test
    void sourceClientRefusesNonHttpsAndCredentialsBeforeNetwork() {
        HttpSkillSourceClient client = new HttpSkillSourceClient(tools.jackson.databind.json.JsonMapper.builder().build());

        assertThatThrownBy(() -> client.fetch(new SkillSourceClient.Source(
            "http://github.com/owner/repo", "main")))
            .isInstanceOf(HttpSkillSourceClient.SkillSourceException.class);
        assertThatThrownBy(() -> client.fetch(new SkillSourceClient.Source(
            "https://user:secret@github.com/owner/repo", "main")))
            .isInstanceOf(HttpSkillSourceClient.SkillSourceException.class);
    }

    private static byte[] zip(String... entries) {
        try {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            try (ZipOutputStream zip = new ZipOutputStream(output, StandardCharsets.UTF_8)) {
                for (int i = 0; i < entries.length; i += 2) {
                    zip.putNextEntry(new ZipEntry(entries[i]));
                    zip.write(entries[i + 1].getBytes(StandardCharsets.UTF_8));
                    zip.closeEntry();
                }
            }
            return output.toByteArray();
        } catch (Exception exception) {
            throw new AssertionError(exception);
        }
    }
}
