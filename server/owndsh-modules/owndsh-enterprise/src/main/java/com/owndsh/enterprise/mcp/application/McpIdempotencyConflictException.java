package com.owndsh.enterprise.mcp.application;

public final class McpIdempotencyConflictException extends RuntimeException {
    public McpIdempotencyConflictException() {
        super("MCP 幂等键已经用于其他请求");
    }
}
