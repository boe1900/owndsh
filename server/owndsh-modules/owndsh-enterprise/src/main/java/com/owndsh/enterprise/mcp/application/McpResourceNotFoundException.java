package com.owndsh.enterprise.mcp.application;

public final class McpResourceNotFoundException extends RuntimeException {
    public McpResourceNotFoundException() {
        super("MCP resource not found");
    }
}
