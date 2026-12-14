package com.owndsh.enterprise.model.web;
import cn.dev33.satoken.annotation.SaCheckPermission;import jakarta.servlet.http.HttpServletRequest;import com.owndsh.enterprise.auth.web.*;import com.owndsh.enterprise.common.api.*;import com.owndsh.enterprise.model.application.*;import java.util.*;import org.springframework.web.bind.annotation.*;
@RestController @RequestMapping("/enterprise/admin/v1/provider-connections/actions") public final class AdminProviderConnectionProbeController{
 private final ProviderConnectionService service;private final IdentityAdminRequestContextResolver contexts;public AdminProviderConnectionProbeController(ProviderConnectionService s,IdentityAdminRequestContextResolver c){service=s;contexts=c;}
 @PostMapping("/probe") @SaCheckPermission("ent:model:write") public EnterpriseResponse<ProviderProbe.ProviderProbeResult> probe(@RequestBody ProviderProbeRequest body,HttpServletRequest req){var c=contexts.resolve(req);try(body;var secret=body.createSecret()){return new EnterpriseResponse<>(service.probeDraft(body.spec(),secret),c.requestId());}}
}
