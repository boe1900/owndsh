package com.owndsh.enterprise.device.web;

import jakarta.servlet.http.HttpServletRequest;
import com.owndsh.enterprise.device.application.DeviceCallContext;

@FunctionalInterface
public interface DeviceRequestContextResolver {
    DeviceCallContext resolve(HttpServletRequest request);
}
