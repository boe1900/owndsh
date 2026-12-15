package com.owndsh.enterprise.device.web;

import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.enterprise.common.api.EnterpriseResponse;
import com.owndsh.enterprise.device.application.DeviceCallContext;
import com.owndsh.enterprise.device.application.DeviceService;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/enterprise/api/v1/devices")
public final class RuntimeDeviceController {
    private final DeviceService devices;
    private final DeviceRequestContextResolver contexts;

    public RuntimeDeviceController(DeviceService devices, DeviceRequestContextResolver contexts) {
        this.devices = devices;
        this.contexts = contexts;
    }

    @PostMapping("/enroll")
    public EnterpriseResponse<DeviceView> enroll(
        @RequestBody DeviceEnrollRequest body,
        HttpServletRequest request
    ) {
        DeviceCallContext context = contexts.resolve(request);
        return new EnterpriseResponse<>(
            DeviceView.from(devices.enroll(context, body.toEnrollment(),
                "v1".equals(request.getHeader("X-OwnDsh-Account-Profile")))),
            context.requestId()
        );
    }

    @PostMapping("/heartbeat")
    public EnterpriseResponse<DeviceView> heartbeat(
        @RequestBody DeviceHeartbeatRequest body,
        HttpServletRequest request
    ) {
        DeviceCallContext context = contexts.resolve(request);
        return new EnterpriseResponse<>(
            DeviceView.from(devices.heartbeat(context, body.toHeartbeat())),
            context.requestId()
        );
    }
}
