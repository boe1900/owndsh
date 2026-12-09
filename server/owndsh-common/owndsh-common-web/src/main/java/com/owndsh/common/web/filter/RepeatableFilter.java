/**
 * [INPUT]: 依赖 Servlet 请求路径、方法与 Content-Type。
 * [OUTPUT]: 为普通 JSON 提供重复读取；模型网关保留原始请求流，由 Controller 限量读取。
 * [POS]: common-web 的请求预读边界，不能在模型网关字节上限执行前把请求体缓存到内存。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
package com.owndsh.common.web.filter;

import jakarta.servlet.*;
import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.common.core.utils.StringUtils;
import org.springframework.http.MediaType;

import java.io.IOException;
import java.util.Set;

/**
 * 可重复读取请求体的过滤器，仅对 JSON 请求包装可重复消费的请求对象。
 *
 * @author owndsh
 */
public class RepeatableFilter implements Filter {
    private static final Set<String> MODEL_GATEWAY_PATHS = Set.of(
        "/enterprise/gateway/v1/chat/completions",
        "/enterprise/gateway/v1/responses",
        "/enterprise/gateway/v1/messages"
    );

    /**
     * 过滤器初始化入口，当前无额外初始化逻辑。
     *
     * @param filterConfig 过滤器配置
     * @throws ServletException 过滤器初始化异常
     */
    @Override
    public void init(FilterConfig filterConfig) throws ServletException {

    }

    /**
     * 为 JSON 请求创建可重复读取的包装器，便于日志、验签等场景多次读取请求体。
     *
     * @param request  原始请求
     * @param response 当前响应
     * @param chain    过滤器链
     * @throws IOException      IO 异常
     * @throws ServletException Servlet 异常
     */
    @Override
    public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
        throws IOException, ServletException {
        ServletRequest requestWrapper = null;
        if (request instanceof HttpServletRequest httpRequest
            && !("POST".equals(httpRequest.getMethod()) && MODEL_GATEWAY_PATHS.contains(httpRequest.getServletPath()))
            && StringUtils.startsWithIgnoreCase(request.getContentType(), MediaType.APPLICATION_JSON_VALUE)) {
            requestWrapper = new RepeatedlyRequestWrapper(httpRequest, response);
        }
        if (null == requestWrapper) {
            chain.doFilter(request, response);
        } else {
            chain.doFilter(requestWrapper, response);
        }
    }

    /**
     * 过滤器销毁入口，当前无额外资源需要释放。
     */
    @Override
    public void destroy() {

    }
}
