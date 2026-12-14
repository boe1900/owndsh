package com.owndsh.web.enterprise;

import cn.dev33.satoken.stp.StpUtil;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import com.owndsh.enterprise.auth.web.AdminSessionCookie;
import com.owndsh.enterprise.auth.EnterpriseIdentityProperties;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.util.WebUtils;

import java.io.IOException;

@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 1)
public final class AdminSessionCookieFilter extends OncePerRequestFilter {
    private final EnterpriseIdentityProperties properties;

    public AdminSessionCookieFilter(EnterpriseIdentityProperties properties) {
        this.properties = properties;
    }

    @Override
    protected void doFilterInternal(
        HttpServletRequest request,
        HttpServletResponse response,
        FilterChain filterChain
    ) throws ServletException, IOException {
        String currentToken = StpUtil.getTokenValue();
        if (currentToken == null || currentToken.isBlank()) {
            Cookie cookie = WebUtils.getCookie(request, AdminSessionCookie.name(properties.getPublicBaseUrl()));
            if (cookie != null && AdminSessionCookie.isValidValue(cookie.getValue())) {
                StpUtil.setTokenValueToStorage(cookie.getValue());
            }
        }
        filterChain.doFilter(request, response);
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getServletPath();
        if (path == null || path.isEmpty()) path = request.getRequestURI();
        return !path.startsWith("/enterprise/admin/") && !path.startsWith("/enterprise/console/");
    }
}
