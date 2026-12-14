package com.owndsh.enterprise.model.domain;

public enum ProviderApiProtocol {
    OPENAI_COMPLETIONS("openai-completions"),
    OPENAI_RESPONSES("openai-responses"),
    ANTHROPIC_MESSAGES("anthropic-messages");

    private final String value;

    ProviderApiProtocol(String value) {
        this.value = value;
    }

    public String value() {
        return value;
    }

    public static ProviderApiProtocol fromValue(String value) {
        for (ProviderApiProtocol protocol : values()) {
            if (protocol.value.equals(value)) return protocol;
        }
        throw new IllegalArgumentException("apiProtocol 不受支持");
    }
}
