/**
 * [INPUT]: 依赖 ModelGatewayController、统一异常边界、真实 parser、可信设备 context 与派生 JSON Schema。
 * [OUTPUT]: 验证三种原生 gateway SSE operation、透明请求 schema、认证失败不读体、UUID/体积与首字节前稳定错误映射。
 * [POS]: 模型网关 Server/OpenAPI 同步门禁，生命周期服务使用 mock 以隔离 HTTP commit 边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
package com.owndsh.enterprise.model.gateway;

import com.networknt.schema.InputFormat;
import com.networknt.schema.Schema;
import com.networknt.schema.SchemaRegistry;
import com.networknt.schema.SpecificationVersion;
import com.owndsh.enterprise.auth.application.AuthFlowException;
import com.owndsh.enterprise.auth.application.PlatformSession;
import com.owndsh.enterprise.auth.domain.PlatformClient;
import com.owndsh.enterprise.common.api.EnterpriseExceptionHandler;
import com.owndsh.enterprise.common.api.EnterpriseRequestIdFilter;
import com.owndsh.enterprise.device.application.DeviceCallContext;
import com.owndsh.enterprise.device.web.DeviceRequestContextResolver;
import com.owndsh.enterprise.model.domain.ProviderApiProtocol;
import com.owndsh.enterprise.quota.application.QuotaExceededException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.json.JsonMapper;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import static org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup;

@Tag("dev")
class T10GatewayApiContractTest {
    private static final String IDEMPOTENCY = "123e4567-e89b-42d3-a456-426614174000";
    private static final SchemaRegistry SCHEMAS =
        SchemaRegistry.withDefaultDialect(SpecificationVersion.DRAFT_2020_12);
    private static final Path CONTRACT_ROOT = findContractRoot();

    private ModelGatewayService gateway;
    private ModelGatewayService.GatewayStream stream;
    private DeviceRequestContextResolver contexts;
    private MockMvc mvc;

    @BeforeEach
    void setUp() throws Exception {
        gateway = mock(ModelGatewayService.class);
        stream = mock(ModelGatewayService.GatewayStream.class);
        doAnswer(invocation -> {
            var output = (java.io.OutputStream) invocation.getArgument(0);
            output.write("data: [DONE]\n\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));
            return null;
        }).when(stream).writeTo(any());
        when(gateway.open(any(), any(), any(), any(), any())).thenReturn(stream);
        contexts = mock(DeviceRequestContextResolver.class);
        when(contexts.resolve(any())).thenAnswer(invocation -> new DeviceCallContext(
            "000000", new PlatformSession(
                101, PlatformClient.DSH_DESKTOP, "harness", "123e4567-e89b-42d3-a456-426614174010"
            ),
            com.owndsh.enterprise.common.api.EnterpriseRequestIds.current(invocation.getArgument(0)),
            "127.0.0.1", new byte[32]
        ));
        var properties = new EnterpriseGatewayProperties();
        properties.setMaxRequestBytes(256);
        mvc = gatewayMvc(properties);
    }

    private MockMvc gatewayMvc(EnterpriseGatewayProperties properties) {
        ModelGatewayController controller = new ModelGatewayController(
            contexts, new GatewayChatRequestParser(JsonMapper.builder().build()), gateway, properties
        );
        return standaloneSetup(controller)
            .setControllerAdvice(new EnterpriseExceptionHandler())
            .addFilters(new EnterpriseRequestIdFilter())
            .build();
    }

    @Test
    void rejectsUnauthenticatedRequestWithoutReadingTheBody() throws Exception {
        doThrow(new AuthFlowException("ENT_AUTH_REQUIRED")).when(contexts).resolve(any());
        MvcResult result = mvc.perform(post("/enterprise/gateway/v1/chat/completions")
                .header("Idempotency-Key", IDEMPOTENCY)
                .contentType(MediaType.APPLICATION_JSON)
                .content(validRequest())
                .with(request -> spy(request)))
            .andExpect(status().isUnauthorized())
            .andExpect(jsonPath("$.error.code").value("ENT_AUTH_REQUIRED"))
            .andReturn();

        verify(result.getRequest(), never()).getInputStream();
        verifyNoInteractions(gateway);
    }

    @Test
    void servesAllNativeOpenApiOperationsAsSse() throws Exception {
        Map<String, ProviderApiProtocol> routes = Map.of(
            "/enterprise/gateway/v1/chat/completions", ProviderApiProtocol.OPENAI_COMPLETIONS,
            "/enterprise/gateway/v1/responses", ProviderApiProtocol.OPENAI_RESPONSES,
            "/enterprise/gateway/v1/messages", ProviderApiProtocol.ANTHROPIC_MESSAGES
        );
        for (var route : routes.entrySet()) {
            MvcResult pending = mvc.perform(post(route.getKey())
                    .header("Idempotency-Key", IDEMPOTENCY)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(validRequest()))
                .andExpect(request().asyncStarted())
                .andReturn();
            mvc.perform(asyncDispatch(pending))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.TEXT_EVENT_STREAM))
                .andExpect(header().exists("X-Request-Id"))
                .andExpect(content().string("data: [DONE]\n\n"));
            verify(gateway).open(any(), any(), eq(route.getValue()), any(), any());
        }

        String openApi = Files.readString(CONTRACT_ROOT.resolve("enterprise-openapi.yaml"));
        assertThat(openApi).contains(
            "/enterprise/gateway/v1/chat/completions:",
            "/enterprise/gateway/v1/responses:",
            "/enterprise/gateway/v1/messages:"
        );
        assertSchema(Files.readString(CONTRACT_ROOT.resolve("fixtures/gateway-request-success.json")),
            "NativeGatewayRequest");
    }

    @Test
    void acceptsMultimodalBodyAboveTheFormerTenMiBLimit() throws Exception {
        var json = JsonMapper.builder().build();
        var body = json.createObjectNode().put("model", "managed").put("stream", true);
        var content = body.putArray("messages").addObject().put("role", "user").putArray("content");
        String image = "data:image/png;base64," + "A".repeat(1024 * 1024);
        for (int i = 0; i < 12; i++) {
            content.addObject().put("type", "image_url").putObject("image_url").put("url", image);
        }
        byte[] bytes = json.writeValueAsBytes(body);
        MockMvc defaultGateway = gatewayMvc(new EnterpriseGatewayProperties());
        MvcResult pending = defaultGateway.perform(post("/enterprise/gateway/v1/chat/completions")
                .header("Idempotency-Key", IDEMPOTENCY)
                .contentType(MediaType.APPLICATION_JSON)
                .content(bytes))
            .andExpect(request().asyncStarted())
            .andReturn();
        defaultGateway.perform(asyncDispatch(pending)).andExpect(status().isOk());
        verify(gateway).open(any(), argThat(request -> request.visibleUtf8Bytes() == bytes.length),
            eq(ProviderApiProtocol.OPENAI_COMPLETIONS), any(), any());
    }

    @Test
    void rejectsInvalidUuidMissingGovernanceFieldsAndChunkedOversizeBeforeService() throws Exception {
        assertError("not-a-uuid", validRequest(), 400, "ENT_INVALID_REQUEST");
        assertError(IDEMPOTENCY, "{\"stream\":true}", 400, "ENT_INVALID_REQUEST");
        assertError(IDEMPOTENCY, "{\"model\":\"m\",\"stream\":false}", 400, "ENT_INVALID_REQUEST");
        assertError(IDEMPOTENCY, "{\"padding\":\"" + "x".repeat(300) + "\"}",
            413, "ENT_REQUEST_TOO_LARGE");

        assertSchema("""
            {"model":"m","stream":true,"input":[{"type":"input_image","image_url":"https://x"}],
             "provider_extension":{"kept":true}}
            """, "NativeGatewayRequest");
    }

    @Test
    void mapsEveryPreByteGatewayFailureToStableJsonStatusAndSchema() throws Exception {
        Map<GatewayException.Kind, Integer> statuses = Map.of(
            GatewayException.Kind.MODEL_NOT_ASSIGNED, 403,
            GatewayException.Kind.REQUEST_TOO_LARGE, 413,
            GatewayException.Kind.UPSTREAM_RATE_LIMITED, 429,
            GatewayException.Kind.UPSTREAM_QUOTA_EXCEEDED, 429,
            GatewayException.Kind.UPSTREAM_AUTH_FAILED, 502,
            GatewayException.Kind.UPSTREAM_INVALID_RESPONSE, 502,
            GatewayException.Kind.PLATFORM_UNAVAILABLE, 503,
            GatewayException.Kind.UPSTREAM_UNAVAILABLE, 503,
            GatewayException.Kind.UPSTREAM_TIMEOUT, 504
        );
        for (var entry : statuses.entrySet()) {
            reset(gateway);
            when(gateway.open(any(), any(), any(), any(), any())).thenThrow(new GatewayException(entry.getKey()));
            assertError(IDEMPOTENCY, validRequest(), entry.getValue(), entry.getKey().code());
        }
    }

    @Test
    void preservesUpstreamRetryAfterOnRateLimit() throws Exception {
        when(gateway.open(any(), any(), any(), any(), any())).thenThrow(new GatewayException(
            GatewayException.Kind.UPSTREAM_RATE_LIMITED,
            GatewayException.Detail.HTTP_STATUS,
            429,
            "upstream-request-1",
            "7"
        ));

        mvc.perform(post("/enterprise/gateway/v1/chat/completions")
                .header("Idempotency-Key", IDEMPOTENCY)
                .contentType(MediaType.APPLICATION_JSON)
                .content(validRequest()))
            .andExpect(status().isTooManyRequests())
            .andExpect(header().string("Retry-After", "7"))
            .andExpect(jsonPath("$.error.code").value("ENT_UPSTREAM_RATE_LIMITED"))
            .andExpect(jsonPath("$.error.retryable").value(true));
    }

    @Test
    void negotiatesJsonQuotaFailureBeforeSseCommit() throws Exception {
        when(gateway.open(any(), any(), any(), any(), any())).thenThrow(new QuotaExceededException(
            QuotaExceededException.Kind.DAILY,
            1_900_900_000_000_000_001L,
            Instant.parse("2026-08-22T16:00:00Z")
        ));
        var response = mvc.perform(post("/enterprise/gateway/v1/chat/completions")
                .header("Idempotency-Key", IDEMPOTENCY)
                .accept(MediaType.TEXT_EVENT_STREAM, MediaType.APPLICATION_JSON)
                .contentType(MediaType.APPLICATION_JSON)
                .content(validRequest()))
            .andExpect(status().isTooManyRequests())
            .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
            .andExpect(jsonPath("$.error.code").value("ENT_QUOTA_DAILY_EXCEEDED"))
            .andExpect(jsonPath("$.error.retryable").value(false))
            .andExpect(jsonPath("$.error.requestId").isNotEmpty())
            .andReturn().getResponse();
        assertSchema(response.getContentAsString(), "EnterpriseErrorResponse");
    }

    private void assertError(String idempotency, String body, int status, String code) throws Exception {
        var response = mvc.perform(post("/enterprise/gateway/v1/chat/completions")
                .header("Idempotency-Key", idempotency)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().is(status))
            .andReturn().getResponse();
        String json = response.getContentAsString();
        assertThat(json).contains("\"code\":\"" + code + "\"");
        assertSchema(json, "EnterpriseErrorResponse");
    }

    private static String validRequest() {
        return "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hello\"}],\"stream\":true}";
    }

    private static void assertSchema(String json, String schemaName) throws Exception {
        Schema schema = SCHEMAS.getSchema(Files.readString(
            CONTRACT_ROOT.resolve("generated/schemas/" + schemaName + ".schema.json")
        ));
        assertThat(schema.validate(json, InputFormat.JSON)).as(json).isEmpty();
    }

    private static Path findContractRoot() {
        String multiModuleRoot = System.getProperty("maven.multiModuleProjectDirectory");
        Path backendRoot = multiModuleRoot == null
            ? Path.of(System.getProperty("basedir")).resolve("../..").normalize()
            : Path.of(multiModuleRoot);
        return backendRoot.resolve("../contracts").normalize();
    }
}
