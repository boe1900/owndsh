package com.owndsh.enterprise.session.web;

import com.owndsh.enterprise.session.application.SessionBatchUpload;
import tools.jackson.databind.JsonNode;

public record SessionBatchRequest(
    String idempotencyKey,
    long fromSeq,
    long toSeq,
    String previousRollingHash,
    String payloadSha256,
    String payloadBase64,
    JsonNode header,
    String title
) {
    public SessionBatchUpload command() {
        return new SessionBatchUpload(
            idempotencyKey,fromSeq,toSeq,previousRollingHash,payloadSha256,payloadBase64,header,title
        );
    }
}
