package com.owndsh.enterprise.skill.application;

import java.io.IOException;
import java.io.InputStream;

public final class SourceArchiveSkillArtifactStore implements SkillArtifactStore {
    @Override
    public void putIfAbsent(String sha256, byte[] artifact) {
        throw new UnsupportedOperationException("SOURCE_ARCHIVE 不保存服务端制品");
    }

    @Override
    public String provider() {
        return "SOURCE_ARCHIVE";
    }

    @Override
    public InputStream open(String sha256) throws IOException {
        throw new IOException("SOURCE_ARCHIVE 不支持直接打开制品");
    }

    @Override
    public long size(String sha256) throws IOException {
        throw new IOException("SOURCE_ARCHIVE 不支持直接查询制品长度");
    }
}
