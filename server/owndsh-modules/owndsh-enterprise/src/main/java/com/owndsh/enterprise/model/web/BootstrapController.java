package com.owndsh.enterprise.model.web;

import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.enterprise.common.api.EnterpriseResponse;
import com.owndsh.enterprise.device.application.DeviceCallContext;
import com.owndsh.enterprise.device.web.DeviceRequestContextResolver;
import com.owndsh.enterprise.model.application.BootstrapService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/enterprise/api/v1/bootstrap")
public final class BootstrapController {
    private final BootstrapService bootstrap;
    private final DeviceRequestContextResolver contexts;

    public BootstrapController(BootstrapService bootstrap, DeviceRequestContextResolver contexts) {
        this.bootstrap = bootstrap;
        this.contexts = contexts;
    }

    @GetMapping
    public EnterpriseResponse<BootstrapView> get(HttpServletRequest request) {
        DeviceCallContext context = contexts.resolve(request);
        return new EnterpriseResponse<>(BootstrapView.from(bootstrap.load(context)), context.requestId());
    }
}
