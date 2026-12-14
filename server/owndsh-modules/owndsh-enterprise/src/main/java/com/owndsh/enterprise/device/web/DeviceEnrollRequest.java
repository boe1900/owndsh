package com.owndsh.enterprise.device.web;

import com.owndsh.enterprise.device.application.DeviceEnrollment;

import java.util.UUID;

public record DeviceEnrollRequest(
    UUID installationId,
    String name,
    String platform,
    String harnessVersion,
    String enterpriseBundleVersion
) {
    public DeviceEnrollment toEnrollment() {
        return new DeviceEnrollment(
            installationId, name, platform, harnessVersion, enterpriseBundleVersion
        );
    }
}
