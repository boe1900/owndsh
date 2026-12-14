package com.owndsh.enterprise.skill;

import com.owndsh.enterprise.skill.application.FilesystemSkillArtifactStore;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Tag("dev")
class SkillArtifactStoreTest {
    @Test
    void savesOnceAndRejectsMismatchedDigest(@TempDir Path root) throws Exception {
        byte[] bytes = "artifact".getBytes();
        String sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        FilesystemSkillArtifactStore store = new FilesystemSkillArtifactStore(root);

        store.putIfAbsent(sha, bytes);
        store.putIfAbsent(sha, bytes);

        assertThat(store.size(sha)).isEqualTo(bytes.length);
        assertThat(store.open(sha).readAllBytes()).containsExactly(bytes);
        assertThatThrownBy(() -> store.putIfAbsent(sha, "changed".getBytes()))
            .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void doesNotReadSymlinkAsArtifact(@TempDir Path root) throws Exception {
        Path external = Files.writeString(root.resolve("external"), "secret");
        String sha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        Files.createSymbolicLink(root.resolve(sha + ".zip"), external);
        FilesystemSkillArtifactStore store = new FilesystemSkillArtifactStore(root);

        assertThatThrownBy(() -> store.open(sha))
            .isInstanceOf(FilesystemSkillArtifactStore.SkillArtifactNotFoundException.class);
    }
}
