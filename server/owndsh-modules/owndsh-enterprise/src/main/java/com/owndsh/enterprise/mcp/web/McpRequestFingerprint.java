package com.owndsh.enterprise.mcp.web;

import org.erdtman.jcs.JsonCanonicalizer;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;

import tools.jackson.databind.json.JsonMapper;

final class McpRequestFingerprint {
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private McpRequestFingerprint() {}

    static String sha256(Object value) {
        try {
            byte[] canonical = new JsonCanonicalizer(JSON.writeValueAsString(value)).getEncodedUTF8();
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(canonical));
        } catch (Exception exception) {
            throw new IllegalStateException("MCP 幂等摘要生成失败", exception);
        }
    }
}
