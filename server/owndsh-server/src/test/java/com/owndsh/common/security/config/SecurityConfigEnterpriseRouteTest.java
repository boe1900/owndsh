package com.owndsh.common.security.config;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class SecurityConfigEnterpriseRouteTest {
    @Test
    void delegatesEnterpriseAuthenticationToDomainRequestContexts() {
        assertThat(SecurityConfig.requiresGlobalLoginCheck("/enterprise/api/v1/bootstrap")).isFalse();
        assertThat(SecurityConfig.requiresGlobalLoginCheck("/enterprise/admin/v1/devices")).isFalse();
        assertThat(SecurityConfig.requiresGlobalLoginCheck("/enterprise/gateway/v1/chat/completions")).isFalse();
        assertThat(SecurityConfig.requiresGlobalLoginCheck("/enterprise/gateway/v1/responses")).isFalse();
        assertThat(SecurityConfig.requiresGlobalLoginCheck("/enterprise/gateway/v1/messages")).isFalse();

        assertThat(SecurityConfig.requiresGlobalLoginCheck("/system/user/list")).isTrue();
        assertThat(SecurityConfig.requiresGlobalLoginCheck("/auth/logout")).isTrue();
    }
}
