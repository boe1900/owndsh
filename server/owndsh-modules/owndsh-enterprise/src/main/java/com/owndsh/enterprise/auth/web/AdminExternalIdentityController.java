package com.owndsh.enterprise.auth.web;

import cn.dev33.satoken.annotation.SaCheckPermission;
import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.enterprise.auth.application.ExternalIdentityQueryService;
import com.owndsh.enterprise.common.api.EnterpriseResponse;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/enterprise/admin/v1/users")
public final class AdminExternalIdentityController {
    private final ExternalIdentityQueryService identities;
    private final IdentityAdminRequestContextResolver contexts;

    public AdminExternalIdentityController(
        ExternalIdentityQueryService identities,
        IdentityAdminRequestContextResolver contexts
    ) {
        this.identities = identities;
        this.contexts = contexts;
    }

    @GetMapping("/{userId}/identity-summary")
    @SaCheckPermission("ent:identity:read")
    public EnterpriseResponse<List<ExternalIdentitySummaryView>> summaries(
        @PathVariable long userId,
        HttpServletRequest request
    ) {
        EnterpriseRequestContext context = contexts.resolve(request);
        return new EnterpriseResponse<>(
            identities.summaries(context.tenantId(), userId).stream()
                .map(ExternalIdentitySummaryView::from)
                .toList(),
            context.requestId()
        );
    }
}
