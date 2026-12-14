package com.owndsh.enterprise.plugin.web;

import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.enterprise.common.api.EnterpriseResponse;
import com.owndsh.enterprise.device.application.DeviceCallContext;
import com.owndsh.enterprise.device.web.DeviceRequestContextResolver;
import com.owndsh.enterprise.plugin.application.PluginRuntimeService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;


@RestController
@RequestMapping("/enterprise/api/v1/plugins")
public final class RuntimePluginController {
    private final PluginRuntimeService runtime;
    private final DeviceRequestContextResolver contexts;

    public RuntimePluginController(PluginRuntimeService runtime, DeviceRequestContextResolver contexts) {
        this.runtime = runtime;
        this.contexts = contexts;
    }

    @GetMapping("/assignments")
    public EnterpriseResponse<PluginViews.RuntimeAssignmentsView> assignments(HttpServletRequest request) {
        DeviceCallContext context = contexts.resolve(request);
        return new EnterpriseResponse<>(PluginViews.runtime(runtime.assignments(context)), context.requestId());
    }

}
