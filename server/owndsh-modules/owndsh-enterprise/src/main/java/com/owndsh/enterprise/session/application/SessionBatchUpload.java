package com.owndsh.enterprise.session.application;

import tools.jackson.databind.JsonNode;

public record SessionBatchUpload(
    String idempotencyKey,
    long fromSeq,
    long toSeq,
    String previousRollingHash,
    String payloadSha256,
    String payloadBase64,
    JsonNode header,
    String title
) {
}
