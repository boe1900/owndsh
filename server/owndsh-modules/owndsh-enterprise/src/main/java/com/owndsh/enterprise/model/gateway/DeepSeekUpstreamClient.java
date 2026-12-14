package com.owndsh.enterprise.model.gateway;

import com.owndsh.enterprise.model.domain.ProviderApiProtocol;

import java.net.URI;
import java.util.Map;
import java.util.Objects;

public interface DeepSeekUpstreamClient {
    UpstreamExchange open(
        URI baseUrl,
        ProviderApiProtocol protocol,
        char[] credential,
        Map<String, String> headers,
        byte[] requestBody,
        int connectTimeoutMs,
        int readTimeoutMs
    );

    interface UpstreamExchange extends AutoCloseable {
        SseEvent next();

        String upstreamRequestId();

        @Override
        void close();
    }

    record SseEvent(byte[] wireBytes, String data) {
        public SseEvent {
            Objects.requireNonNull(wireBytes, "wireBytes");
            Objects.requireNonNull(data, "data");
            wireBytes = wireBytes.clone();
        }

        @Override
        public byte[] wireBytes() {
            return wireBytes.clone();
        }

        public boolean done() {
            return "[DONE]".equals(data.strip());
        }
    }
}
