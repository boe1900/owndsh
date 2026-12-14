package com.owndsh.enterprise.model.web;

import cn.dev33.satoken.annotation.SaCheckPermission;
import com.owndsh.enterprise.auth.web.IdentityAdminRequestContextResolver;
import com.owndsh.enterprise.common.api.EnterpriseResponse;
import com.owndsh.enterprise.model.application.ProviderConnectionService;
import com.owndsh.enterprise.model.application.ProviderProbe;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/enterprise/admin/v1/provider-connections")
public final class AdminProviderConnectionTestController {
    private final ProviderConnectionService service;
    private final IdentityAdminRequestContextResolver contexts;

    public AdminProviderConnectionTestController(ProviderConnectionService service, IdentityAdminRequestContextResolver contexts) {
        this.service = service;
        this.contexts = contexts;
    }

    @PostMapping("/{connectionId}/actions/test")
    @SaCheckPermission("ent:model:write")
    public EnterpriseResponse<ProviderProbe.ProviderProbeResult> test(@PathVariable long connectionId, HttpServletRequest request) {
        var context = contexts.resolve(request);
        return new EnterpriseResponse<>(service.test(context.tenantId(), connectionId, null), context.requestId());
    }
}
