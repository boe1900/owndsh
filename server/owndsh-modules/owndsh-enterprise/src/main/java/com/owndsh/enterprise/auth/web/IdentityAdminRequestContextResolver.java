package com.owndsh.enterprise.auth.web;

import jakarta.servlet.http.HttpServletRequest;

/**
 * 管理员请求上下文解析端口。
 */
public interface IdentityAdminRequestContextResolver {
    EnterpriseRequestContext resolve(HttpServletRequest request);
}
