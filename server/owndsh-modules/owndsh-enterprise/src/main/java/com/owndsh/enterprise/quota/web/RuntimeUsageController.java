package com.owndsh.enterprise.quota.web;

import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.enterprise.common.api.EnterpriseResponse;
import com.owndsh.enterprise.device.application.DeviceAccessException;
import com.owndsh.enterprise.device.application.DeviceCallContext;
import com.owndsh.enterprise.device.application.DeviceService;
import com.owndsh.enterprise.device.domain.EnterpriseDevice;
import com.owndsh.enterprise.device.web.DeviceRequestContextResolver;
import com.owndsh.enterprise.quota.application.QuotaUsageQueryService;
import com.owndsh.enterprise.quota.persistence.QuotaSubjectStore;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/enterprise/api/v1/usage/me")
public final class RuntimeUsageController {
    private final DeviceRequestContextResolver contexts;
    private final DeviceService devices;
    private final QuotaSubjectStore subjects;
    private final QuotaUsageQueryService usage;

    public RuntimeUsageController(
        DeviceRequestContextResolver contexts,
        DeviceService devices,
        QuotaSubjectStore subjects,
        QuotaUsageQueryService usage
    ) {
        this.contexts = contexts;
        this.devices = devices;
        this.subjects = subjects;
        this.usage = usage;
    }

    @GetMapping
    public EnterpriseResponse<List<MyQuotaUsageView>> get(HttpServletRequest request) {
        DeviceCallContext context = contexts.resolve(request);
        EnterpriseDevice device = devices.requireActive(context);
        QuotaSubjectStore.QuotaUser user = subjects.findActiveUser(device.userId())
            .orElseThrow(() -> new DeviceAccessException("ENT_PERMISSION_DENIED"));
        List<MyQuotaUsageView> result = usage.myUsage(context.tenantId(), user.id())
            .stream().map(MyQuotaUsageView::from).toList();
        return new EnterpriseResponse<>(result, context.requestId());
    }
}
