package com.owndsh.enterprise.model.web;

import com.owndsh.enterprise.model.application.ModelOnboardingService;

import java.util.List;

public record ModelOnboardingView(
    ProviderView provider,
    ProviderConnectionView connection,
    List<ManagedModelView> models
) {
    public static ModelOnboardingView from(ModelOnboardingService.Result result) {
        return new ModelOnboardingView(
            ProviderView.from(result.provider()),
            ProviderConnectionView.from(result.connection()),
            result.models().stream().map(ManagedModelView::from).toList()
        );
    }
}
