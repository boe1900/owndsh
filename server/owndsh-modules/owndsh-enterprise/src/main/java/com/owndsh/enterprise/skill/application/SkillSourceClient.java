package com.owndsh.enterprise.skill.application;

import java.util.Objects;

public interface SkillSourceClient {
    java.util.regex.Pattern COMMIT = java.util.regex.Pattern.compile("^[0-9a-f]{7,64}$");

    FetchedArchive fetch(Source source);

    default FetchedArchive fetch(Source source, char[] credential) {
        if (credential != null && credential.length > 0) {
            throw new IllegalStateException("源码客户端不支持访问凭据");
        }
        return fetch(source);
    }

    record Source(String repositoryUrl, String revision) {
        public Source {
            if (repositoryUrl == null || repositoryUrl.isBlank() || revision == null || revision.isBlank()) {
                throw new IllegalArgumentException("skill source 地址和 revision 不能为空");
            }
        }
    }

    record FetchedArchive(String resolvedCommit, byte[] archive) {
        public FetchedArchive {
            Objects.requireNonNull(resolvedCommit, "resolvedCommit");
            if (!COMMIT.matcher(resolvedCommit).matches()) throw new IllegalArgumentException("resolvedCommit 非法");
            Objects.requireNonNull(archive, "archive");
            if (archive.length == 0) throw new IllegalArgumentException("archive 不能为空");
            archive = archive.clone();
        }

        @Override
        public byte[] archive() {
            return archive.clone();
        }
    }
}
