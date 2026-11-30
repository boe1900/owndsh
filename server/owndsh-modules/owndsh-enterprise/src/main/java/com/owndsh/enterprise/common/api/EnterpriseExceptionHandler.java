/**
 * [INPUT]: 依赖企业业务（含 MCP）/revision 异常、Sa-Token、MVC 绑定与当前 requestId。
 * [OUTPUT]: 提供稳定错误 envelope，含 Remote 票据失效后的重连提示，记录脱敏校验日志。
 * [POS]: common/api 的企业 Controller 专用异常边界，优先于 Host 通用 R 响应处理器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
package com.owndsh.enterprise.common.api;

import cn.dev33.satoken.exception.NotLoginException;
import cn.dev33.satoken.exception.NotPermissionException;
import cn.dev33.satoken.exception.NotRoleException;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import lombok.extern.slf4j.Slf4j;
import com.owndsh.enterprise.auth.adapter.IdentityAuthenticationException;
import com.owndsh.enterprise.auth.adapter.IdentitySourceConfigurationException;
import com.owndsh.enterprise.auth.adapter.LocalPasswordChangeRejectedException;
import com.owndsh.enterprise.auth.application.IdentityAlreadyLinkedException;
import com.owndsh.enterprise.auth.application.AccessGroupInUseException;
import com.owndsh.enterprise.auth.application.IdentityResourceNotFoundException;
import com.owndsh.enterprise.auth.application.MemberManagementException;
import com.owndsh.enterprise.auth.application.AuthFlowException;
import com.owndsh.enterprise.auth.application.PlatformSessionRevokedException;
import com.owndsh.enterprise.device.application.DeviceAccessException;
import com.owndsh.enterprise.device.application.DeviceBindingConflictException;
import com.owndsh.enterprise.device.application.DeviceNotFoundException;
import com.owndsh.enterprise.remote.domain.RemoteControlException;
import com.owndsh.enterprise.model.application.ModelResourceNotFoundException;
import com.owndsh.enterprise.model.application.ManagedModelInUseException;
import com.owndsh.enterprise.model.application.ModelSetInUseException;
import com.owndsh.enterprise.model.application.ProviderInUseException;
import com.owndsh.enterprise.model.application.ProviderConnectionInUseException;
import com.owndsh.enterprise.crypto.SecretCipherException;
import com.owndsh.enterprise.mcp.application.McpResourceNotFoundException;
import com.owndsh.enterprise.mcp.application.McpIdempotencyConflictException;
import com.owndsh.enterprise.model.gateway.GatewayException;
import com.owndsh.enterprise.quota.application.QuotaExceededException;
import com.owndsh.enterprise.quota.application.QuotaResourceNotFoundException;
import com.owndsh.enterprise.quota.application.QuotaPolicyInUseException;
import com.owndsh.enterprise.plugin.application.PluginAccessException;
import com.owndsh.enterprise.plugin.application.PluginResourceNotFoundException;
import com.owndsh.enterprise.quota.application.RequestAlreadyCompletedException;
import com.owndsh.enterprise.quota.application.RequestInProgressException;
import com.owndsh.enterprise.revision.RevisionConflictException;
import com.owndsh.enterprise.session.application.SessionException;
import com.owndsh.enterprise.skill.application.SkillArchiveValidator;
import com.owndsh.enterprise.skill.application.SkillResourceNotFoundException;
import com.owndsh.enterprise.skill.application.HttpSkillSourceClient;
import com.owndsh.enterprise.skill.application.SkillSourceCredentialService;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

/**
 * 企业 API 稳定异常映射。
 */
@Slf4j
@Order(Ordered.HIGHEST_PRECEDENCE)
@RestControllerAdvice(basePackages = "com.owndsh.enterprise")
public final class EnterpriseExceptionHandler {
    @ExceptionHandler(AuthFlowException.class)
    public ResponseEntity<EnterpriseErrorResponse> authFlow(
        AuthFlowException exception,
        HttpServletRequest request
    ) {
        HttpStatus status = switch (exception.code()) {
            case "ENT_INVALID_REQUEST", "ENT_INVALID_REDIRECT_URI", "ENT_PKCE_REQUIRED" -> HttpStatus.BAD_REQUEST;
            case "ENT_DEVICE_REVOKED" -> HttpStatus.FORBIDDEN;
            default -> HttpStatus.UNAUTHORIZED;
        };
        String message = switch (exception.code()) {
            case "ENT_INVALID_REDIRECT_URI" -> "redirect URI 不合法";
            case "ENT_PKCE_REQUIRED" -> "必须使用 PKCE S256";
            case "ENT_AUTH_CODE_INVALID" -> "授权码无效";
            case "ENT_PKCE_INVALID" -> "PKCE 校验失败";
            case "ENT_AUTH_SESSION_EXPIRED" -> "登录事务已过期";
            case "ENT_AUTH_REQUIRED" -> "身份认证失败";
            case "ENT_DEVICE_REVOKED" -> "设备已撤销";
            default -> "请求参数不合法";
        };
        return error(status, exception.code(), message, false, null, request);
    }

    @ExceptionHandler(DeviceAccessException.class)
    public ResponseEntity<EnterpriseErrorResponse> deviceAccess(
        DeviceAccessException exception,
        HttpServletRequest request
    ) {
        String message = "ENT_DEVICE_REVOKED".equals(exception.code()) ? "设备已撤销" : "没有访问权限";
        return error(HttpStatus.FORBIDDEN, exception.code(), message, false, null, request);
    }

    @ExceptionHandler(PlatformSessionRevokedException.class)
    public ResponseEntity<EnterpriseErrorResponse> platformSessionRevoked(HttpServletRequest request) {
        return error(HttpStatus.FORBIDDEN, "ENT_DEVICE_REVOKED", "设备已撤销", false, null, request);
    }

    @ExceptionHandler(DeviceNotFoundException.class)
    public ResponseEntity<EnterpriseErrorResponse> deviceNotFound(HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "ENT_RESOURCE_NOT_FOUND", "设备不存在", false, null, request);
    }

    @ExceptionHandler(DeviceBindingConflictException.class)
    public ResponseEntity<EnterpriseErrorResponse> deviceBindingConflict(
        DeviceBindingConflictException exception,
        HttpServletRequest request
    ) {
        return error(
            HttpStatus.CONFLICT,
            exception.errorCode(),
            "设备已绑定其他用户",
            false,
            null,
            request
        );
    }

    @ExceptionHandler(RemoteControlException.class)
    public ResponseEntity<EnterpriseErrorResponse> remote(
        RemoteControlException exception,
        HttpServletRequest request
    ) {
        HttpStatus status = switch (exception.code()) {
            case "ENT_REMOTE_LINK_NOT_FOUND", "ENT_RESOURCE_NOT_FOUND" -> HttpStatus.NOT_FOUND;
            case "ENT_DEVICE_REVOKED", "ENT_PERMISSION_DENIED" -> HttpStatus.FORBIDDEN;
            case "ENT_REMOTE_UNAVAILABLE", "ENT_REMOTE_TURN_NOT_CONFIGURED" -> HttpStatus.SERVICE_UNAVAILABLE;
            default -> HttpStatus.CONFLICT;
        };
        String message = switch (exception.code()) {
            case "ENT_REMOTE_DISABLED" -> "设备未开启远控";
            case "ENT_REMOTE_UNAVAILABLE" -> "设备当前不在线";
            case "ENT_REMOTE_FEATURE_NOT_SUPPORTED" -> "设备不支持请求的远控能力";
            case "ENT_REMOTE_TURN_NOT_CONFIGURED" -> "远程中继服务尚未配置";
            case "ENT_REMOTE_LINK_NOT_FOUND" -> "远控连接不存在或已过期";
            case "ENT_REMOTE_TICKET_EXPIRED" -> "远控票据已使用或失效，请重新连接";
            case "ENT_IDEMPOTENCY_CONFLICT" -> "幂等键已经用于其他请求";
            default -> "远控请求被拒绝";
        };
        return error(status, exception.code(), message, status == HttpStatus.SERVICE_UNAVAILABLE, null, request);
    }

    @ExceptionHandler(RevisionConflictException.class)
    public ResponseEntity<EnterpriseErrorResponse> revision(
        RevisionConflictException exception,
        HttpServletRequest request
    ) {
        return error(
            HttpStatus.CONFLICT,
            RevisionConflictException.ERROR_CODE,
            "资源已被其他请求修改",
            false,
            new RevisionConflictDetails(exception.currentRevision(), exception.expectedRevision()),
            request
        );
    }

    @ExceptionHandler(IdentityResourceNotFoundException.class)
    public ResponseEntity<EnterpriseErrorResponse> notFound(HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "ENT_RESOURCE_NOT_FOUND", "身份资源不存在", false, null, request);
    }

    @ExceptionHandler(McpResourceNotFoundException.class)
    public ResponseEntity<EnterpriseErrorResponse> mcpNotFound(HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "ENT_RESOURCE_NOT_FOUND", "MCP 资源不存在", false, null, request);
    }

    @ExceptionHandler(McpIdempotencyConflictException.class)
    public ResponseEntity<EnterpriseErrorResponse> mcpIdempotencyConflict(HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "ENT_IDEMPOTENCY_CONFLICT", "幂等键已经用于其他请求", false, null, request);
    }

    @ExceptionHandler(MemberManagementException.class)
    public ResponseEntity<EnterpriseErrorResponse> member(
        MemberManagementException exception,
        HttpServletRequest request
    ) {
        if (exception.kind() == MemberManagementException.Kind.NOT_FOUND) {
            return error(HttpStatus.NOT_FOUND, "ENT_RESOURCE_NOT_FOUND", "成员不存在", false, null, request);
        }
        if (exception.kind() == MemberManagementException.Kind.LAST_IDENTITY) {
            return error(
                HttpStatus.CONFLICT,
                "ENT_LAST_MEMBER_IDENTITY",
                "成员必须保留至少一种可用登录方式",
                false,
                null,
                request
            );
        }
        if (exception.kind() == MemberManagementException.Kind.USERNAME_EXISTS) {
            return error(HttpStatus.BAD_REQUEST, "ENT_INVALID_REQUEST", "成员账号已存在", false, null, request);
        }
        return error(
            HttpStatus.CONFLICT,
            "ENT_LAST_ENTERPRISE_ADMIN",
            "必须保留至少一个启用的企业管理员",
            false,
            null,
            request
        );
    }

    @ExceptionHandler(LocalPasswordChangeRejectedException.class)
    public ResponseEntity<EnterpriseErrorResponse> localPassword(
        LocalPasswordChangeRejectedException exception,
        HttpServletRequest request
    ) {
        String message = switch (exception.kind()) {
            case CURRENT_PASSWORD_INVALID -> "当前密码不正确";
            case LOCAL_PASSWORD_UNAVAILABLE -> "当前账号没有 LOCAL 密码";
            case NEW_PASSWORD_REJECTED -> "新密码不符合要求";
        };
        return error(HttpStatus.BAD_REQUEST, "ENT_INVALID_REQUEST", message, false, null, request);
    }

    @ExceptionHandler(ModelResourceNotFoundException.class)
    public ResponseEntity<EnterpriseErrorResponse> modelNotFound(HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "ENT_RESOURCE_NOT_FOUND", "模型资源不存在", false, null, request);
    }

    @ExceptionHandler(ProviderInUseException.class)
    public ResponseEntity<EnterpriseErrorResponse> providerInUse(ProviderInUseException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, ProviderInUseException.ERROR_CODE, exception.getMessage(), false, null, request);
    }

    @ExceptionHandler(ProviderConnectionInUseException.class)
    public ResponseEntity<EnterpriseErrorResponse> providerConnectionInUse(ProviderConnectionInUseException exception, HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, ProviderConnectionInUseException.ERROR_CODE, exception.getMessage(), false, null, request);
    }

    @ExceptionHandler(SecretCipherException.class)
    public ResponseEntity<EnterpriseErrorResponse> secretCipher(
        SecretCipherException exception,
        HttpServletRequest request
    ) {
        log.warn("企业连接密钥无法解密 requestId={} type={}", EnterpriseRequestIds.current(request), exception.getClass().getSimpleName());
        return error(HttpStatus.BAD_REQUEST, "ENT_INVALID_REQUEST", "连接密钥无法解密，请编辑连接并替换 API Key", false, null, request);
    }

    @ExceptionHandler(ManagedModelInUseException.class)
    public ResponseEntity<EnterpriseErrorResponse> modelInUse(
        ManagedModelInUseException exception,
        HttpServletRequest request
    ) {
        var blockers = exception.blockers();
        String message = blockers.usageLedgerCount() > 0
            ? "该模型已有历史用量记录，不能删除，请保持停用或归档。"
            : blockers.usageReservationCount() > 0
                ? "该模型已有请求记录，不能删除，请保持停用或归档。"
                : "该模型仍被配置引用，请先移除模型授权、模型集成员关系或模型配额策略。";
        return error(
            HttpStatus.CONFLICT,
            ManagedModelInUseException.ERROR_CODE,
            message,
            false,
            new ResourceInUseDetails(
                blockers.modelGrantCount(), blockers.modelSetCount(), blockers.modelQuotaPolicyCount(),
                blockers.usageReservationCount(), blockers.usageLedgerCount()
            ),
            request
        );
    }

    @ExceptionHandler(ModelSetInUseException.class)
    public ResponseEntity<EnterpriseErrorResponse> modelSetInUse(
        ModelSetInUseException exception,
        HttpServletRequest request
    ) {
        var blockers = exception.blockers();
        return error(
            HttpStatus.CONFLICT,
            ModelSetInUseException.ERROR_CODE,
            "该模型集仍被访问授权或配额策略引用，请先移除相关策略。",
            false,
            new ModelSetInUseDetails(blockers.modelGrantCount(), blockers.quotaPolicyCount()),
            request
        );
    }

    @ExceptionHandler(AccessGroupInUseException.class)
    public ResponseEntity<EnterpriseErrorResponse> accessGroupInUse(
        AccessGroupInUseException exception,
        HttpServletRequest request
    ) {
        var blockers = exception.blockers();
        return error(
            HttpStatus.CONFLICT,
            AccessGroupInUseException.ERROR_CODE,
            "该用户组仍被授权或外部组映射引用，请先解除相关关联。",
            false,
            new AccessGroupInUseDetails(
                blockers.modelGrantCount(), blockers.mcpGrantCount(), blockers.quotaPolicyCount(),
                blockers.externalGroupMappingCount()
            ),
            request
        );
    }

    @ExceptionHandler(QuotaResourceNotFoundException.class)
    public ResponseEntity<EnterpriseErrorResponse> quotaNotFound(HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "ENT_RESOURCE_NOT_FOUND", "配额资源不存在", false, null, request);
    }

    @ExceptionHandler(QuotaPolicyInUseException.class)
    public ResponseEntity<EnterpriseErrorResponse> quotaPolicyInUse(
        QuotaPolicyInUseException exception,
        HttpServletRequest request
    ) {
        return error(
            HttpStatus.CONFLICT,
            QuotaPolicyInUseException.ERROR_CODE,
            "该配额策略已有使用窗口记录，不能删除，请停用该策略。",
            false,
            new QuotaPolicyInUseDetails(exception.quotaWindowCount()),
            request
        );
    }

    @ExceptionHandler(PluginResourceNotFoundException.class)
    public ResponseEntity<EnterpriseErrorResponse> pluginNotFound(HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "ENT_RESOURCE_NOT_FOUND", "插件资源不存在", false, null, request);
    }

    @ExceptionHandler(PluginAccessException.class)
    public ResponseEntity<EnterpriseErrorResponse> pluginNotAssigned(HttpServletRequest request) {
        return error(
            HttpStatus.FORBIDDEN, PluginAccessException.ERROR_CODE, "未分配该插件版本", false, null, request
        );
    }

    @ExceptionHandler(SkillArchiveValidator.SkillArchiveException.class)
    public ResponseEntity<EnterpriseErrorResponse> skillArchive(
        SkillArchiveValidator.SkillArchiveException exception,
        HttpServletRequest request
    ) {
        return error(HttpStatus.BAD_REQUEST, "ENT_INVALID_REQUEST", "技能归档校验失败", false, null, request);
    }

    @ExceptionHandler(HttpSkillSourceClient.SkillSourceException.class)
    public ResponseEntity<EnterpriseErrorResponse> skillSource(
        HttpSkillSourceClient.SkillSourceException exception,
        HttpServletRequest request
    ) {
        HttpStatus status = switch (exception.kind()) {
            case INVALID_REQUEST -> HttpStatus.BAD_REQUEST;
            case AUTH_FAILED -> HttpStatus.BAD_REQUEST;
            case UPSTREAM_INVALID -> HttpStatus.BAD_GATEWAY;
            case UPSTREAM_UNAVAILABLE -> HttpStatus.SERVICE_UNAVAILABLE;
        };
        String code = switch (exception.kind()) {
            case INVALID_REQUEST -> "ENT_INVALID_REQUEST";
            case AUTH_FAILED -> "ENT_SOURCE_CREDENTIAL_INVALID";
            case UPSTREAM_INVALID -> "ENT_UPSTREAM_INVALID_RESPONSE";
            case UPSTREAM_UNAVAILABLE -> "ENT_UPSTREAM_UNAVAILABLE";
        };
        boolean retryable = exception.kind() == HttpSkillSourceClient.Kind.UPSTREAM_UNAVAILABLE;
        String message = exception.kind() == HttpSkillSourceClient.Kind.AUTH_FAILED
            ? "仓库访问凭据无权读取该源码"
            : "技能源码源暂时不可用或返回无效响应";
        return error(status, code, message, retryable, null, request);
    }

    @ExceptionHandler(SkillSourceCredentialService.SourceCredentialException.class)
    public ResponseEntity<EnterpriseErrorResponse> skillSourceCredential(
        SkillSourceCredentialService.SourceCredentialException exception,
        HttpServletRequest request
    ) {
        return error(HttpStatus.BAD_REQUEST, "ENT_SOURCE_CREDENTIAL_INVALID", exception.getMessage(), false, null, request);
    }

    @ExceptionHandler(SkillResourceNotFoundException.class)
    public ResponseEntity<EnterpriseErrorResponse> skillNotFound(HttpServletRequest request) {
        return error(HttpStatus.NOT_FOUND, "ENT_RESOURCE_NOT_FOUND", "技能资源不存在", false, null, request);
    }

    @ExceptionHandler(SessionException.class)
    public ResponseEntity<EnterpriseErrorResponse> session(
        SessionException exception,
        HttpServletRequest request
    ) {
        HttpStatus status = switch (exception.kind()) {
            case FORMAT_UNSUPPORTED -> HttpStatus.BAD_REQUEST;
            case BATCH_TOO_LARGE -> HttpStatus.PAYLOAD_TOO_LARGE;
            case SEQ_GAP, DIVERGED, SOURCE_DEVICE_CONFLICT -> HttpStatus.CONFLICT;
            case CONTENT_EXPIRED, NOT_FOUND -> HttpStatus.NOT_FOUND;
        };
        String message = switch (exception.kind()) {
            case FORMAT_UNSUPPORTED -> "Session 格式不受支持";
            case BATCH_TOO_LARGE -> "Session 批次超过限制";
            case SEQ_GAP -> "Session 事件序列存在缺口";
            case DIVERGED -> "Session 事件链已经分叉";
            case SOURCE_DEVICE_CONFLICT -> "Session 已绑定其他源设备";
            case CONTENT_EXPIRED -> "Session 正文已删除或过期";
            case NOT_FOUND -> "Session 不存在";
        };
        return error(status,exception.errorCode(),message,false,null,request);
    }

    @ExceptionHandler(GatewayException.class)
    public ResponseEntity<EnterpriseErrorResponse> gateway(
        GatewayException exception,
        HttpServletRequest request
    ) {
        HttpStatus status = switch (exception.kind()) {
            case MODEL_NOT_ASSIGNED -> HttpStatus.FORBIDDEN;
            case REQUEST_TOO_LARGE -> HttpStatus.PAYLOAD_TOO_LARGE;
            case UPSTREAM_RATE_LIMITED, UPSTREAM_QUOTA_EXCEEDED -> HttpStatus.TOO_MANY_REQUESTS;
            case UPSTREAM_AUTH_FAILED, UPSTREAM_INVALID_RESPONSE -> HttpStatus.BAD_GATEWAY;
            case PLATFORM_UNAVAILABLE, UPSTREAM_UNAVAILABLE -> HttpStatus.SERVICE_UNAVAILABLE;
            case UPSTREAM_TIMEOUT -> HttpStatus.GATEWAY_TIMEOUT;
        };
        String message = switch (exception.kind()) {
            case MODEL_NOT_ASSIGNED -> "未分配该企业模型";
            case REQUEST_TOO_LARGE -> "请求体过大";
            case UPSTREAM_AUTH_FAILED -> "模型上游认证失败";
            case UPSTREAM_RATE_LIMITED -> "模型上游请求受限";
            case UPSTREAM_QUOTA_EXCEEDED -> "模型上游额度已用完";
            case UPSTREAM_INVALID_RESPONSE -> "模型上游响应无效";
            case PLATFORM_UNAVAILABLE -> "企业平台暂时不可用";
            case UPSTREAM_UNAVAILABLE -> "模型上游暂时不可用";
            case UPSTREAM_TIMEOUT -> "模型上游响应超时";
        };
        boolean retryable = exception.kind() == GatewayException.Kind.PLATFORM_UNAVAILABLE
            || exception.kind() == GatewayException.Kind.UPSTREAM_RATE_LIMITED
            || exception.kind() == GatewayException.Kind.UPSTREAM_UNAVAILABLE
            || exception.kind() == GatewayException.Kind.UPSTREAM_TIMEOUT;
        ResponseEntity<EnterpriseErrorResponse> response = error(
            status, exception.code(), message, retryable, null, request
        );
        if (exception.retryAfter() == null) return response;
        return ResponseEntity.status(status)
            .headers(headers -> response.getHeaders().forEach(headers::put))
            .header(HttpHeaders.RETRY_AFTER, exception.retryAfter())
            .body(response.getBody());
    }

    @ExceptionHandler(QuotaExceededException.class)
    public ResponseEntity<EnterpriseErrorResponse> quotaExceeded(
        QuotaExceededException exception,
        HttpServletRequest request
    ) {
        String message = switch (exception.kind()) {
            case FIVE_HOURS -> "当前 5 小时 Token 配额已用完";
            case DAILY -> "今日 Token 配额已用完";
            case WEEKLY -> "本周 Token 配额已用完";
            case MONTHLY -> "本月 Token 配额已用完";
            case RPM -> "每分钟请求配额已用完";
            case CONCURRENCY -> "并发请求配额已用完";
        };
        return error(
            HttpStatus.TOO_MANY_REQUESTS,
            exception.kind().errorCode(),
            message,
            false,
            new QuotaExceededDetails(Long.toString(exception.policyId()), exception.resetsAt()),
            request
        );
    }

    @ExceptionHandler(RequestInProgressException.class)
    public ResponseEntity<EnterpriseErrorResponse> requestInProgress(
        RequestInProgressException exception,
        HttpServletRequest request
    ) {
        return error(
            HttpStatus.CONFLICT,
            "ENT_REQUEST_IN_PROGRESS",
            "相同请求正在处理中",
            false,
            new RequestConflictDetails(
                exception.originalRequestId(), RequestConflictDetails.Result.IN_PROGRESS
            ),
            request
        );
    }

    @ExceptionHandler(RequestAlreadyCompletedException.class)
    public ResponseEntity<EnterpriseErrorResponse> requestAlreadyCompleted(
        RequestAlreadyCompletedException exception,
        HttpServletRequest request
    ) {
        return error(
            HttpStatus.CONFLICT,
            "ENT_REQUEST_ALREADY_COMPLETED",
            "相同请求已经结束",
            false,
            new RequestConflictDetails(
                exception.originalRequestId(), RequestConflictDetails.Result.COMPLETED
            ),
            request
        );
    }

    @ExceptionHandler(IdentityAlreadyLinkedException.class)
    public ResponseEntity<EnterpriseErrorResponse> alreadyLinked(HttpServletRequest request) {
        return error(HttpStatus.CONFLICT, "ENT_IDENTITY_ALREADY_LINKED", "外部身份已绑定", false, null, request);
    }

    @ExceptionHandler(IdentityAuthenticationException.class)
    public ResponseEntity<EnterpriseErrorResponse> authentication(HttpServletRequest request) {
        return error(HttpStatus.UNAUTHORIZED, "ENT_AUTH_REQUIRED", "身份认证失败", false, null, request);
    }

    @ExceptionHandler({NotPermissionException.class, NotRoleException.class})
    public ResponseEntity<EnterpriseErrorResponse> permission(HttpServletRequest request) {
        return error(HttpStatus.FORBIDDEN, "ENT_PERMISSION_DENIED", "没有访问权限", false, null, request);
    }

    @ExceptionHandler(NotLoginException.class)
    public ResponseEntity<EnterpriseErrorResponse> notLogin(HttpServletRequest request) {
        return error(HttpStatus.UNAUTHORIZED, "ENT_AUTH_REQUIRED", "需要登录", false, null, request);
    }

    @ExceptionHandler({
        IdentitySourceConfigurationException.class,
        IllegalArgumentException.class,
        DataIntegrityViolationException.class,
        ServletException.class,
        HttpMessageNotReadableException.class,
        MethodArgumentTypeMismatchException.class
    })
    public ResponseEntity<EnterpriseErrorResponse> invalidRequest(
        Exception exception,
        HttpServletRequest request
    ) {
        log.warn(
            "企业请求参数校验失败 requestId={} method={} uri={} exceptionType={} reason={} causeType={} causeReason={} contentType={} contentLength={}",
            EnterpriseRequestIds.current(request), request.getMethod(), request.getRequestURI(),
            exception.getClass().getSimpleName(), diagnosticMessage(exception),
            exception.getCause() == null ? null : exception.getCause().getClass().getSimpleName(),
            exception.getCause() == null ? null : diagnosticMessage(exception.getCause()),
            request.getContentType(), request.getContentLengthLong()
        );
        String message = exception instanceof IllegalArgumentException argument
            ? clientMessage(argument)
            : "请求参数不合法";
        return error(
            HttpStatus.BAD_REQUEST,
            "ENT_INVALID_REQUEST",
            message,
            false,
            null,
            request
        );
    }

    @ExceptionHandler(RuntimeException.class)
    public ResponseEntity<EnterpriseErrorResponse> unexpected(RuntimeException exception, HttpServletRequest request) {
        String requestId = EnterpriseRequestIds.current(request);
        // 故障类型足够支持告警；异常对象可能携带数据库/Redis 凭据，不能写入日志。
        log.error("企业 API 执行失败 requestId={} type={}", requestId, exception.getClass().getSimpleName());
        return error(
            HttpStatus.SERVICE_UNAVAILABLE,
            "ENT_PLATFORM_UNAVAILABLE",
            "企业平台暂时不可用",
            true,
            null,
            request
        );
    }

    private static ResponseEntity<EnterpriseErrorResponse> error(
        HttpStatus status,
        String code,
        String message,
        boolean retryable,
        Object details,
        HttpServletRequest request
    ) {
        String requestId = EnterpriseRequestIds.current(request);
        EnterpriseErrorResponse body = new EnterpriseErrorResponse(
            new EnterpriseError(code, message, requestId, retryable, details)
        );
        return ResponseEntity.status(status)
            .header(EnterpriseRequestIds.HEADER, requestId)
            .body(body);
    }

    private static String diagnosticMessage(Throwable exception) {
        String message = exception.getMessage();
        if (message == null || message.isBlank()) return null;
        String compact = message.replace('\n', ' ').replace('\r', ' ');
        return compact.length() <= 256 ? compact : compact.substring(0, 256) + "…";
    }

    private static String clientMessage(IllegalArgumentException exception) {
        String message = diagnosticMessage(exception);
        if (message == null || message.length() > 200 || !message.matches(".*[\\u4e00-\\u9fff].*")) {
            return "请求参数不合法";
        }
        if (message.matches("(?i).*\\b(sql|jdbc|select|insert|update|delete|secret|token|password|cipher|http)\\b.*")) {
            return "请求参数不合法";
        }
        return message;
    }
}
