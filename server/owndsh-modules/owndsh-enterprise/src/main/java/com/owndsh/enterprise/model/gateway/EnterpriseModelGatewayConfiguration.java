package com.owndsh.enterprise.model.gateway;

import com.owndsh.enterprise.audit.AuditSink;
import com.owndsh.enterprise.crypto.SecretCipher;
import com.owndsh.enterprise.device.application.DeviceService;
import com.owndsh.enterprise.model.application.EffectiveModelResolver;
import com.owndsh.enterprise.model.persistence.BootstrapUserStore;
import com.owndsh.enterprise.model.persistence.ManagedModelStore;
import com.owndsh.enterprise.model.persistence.ProviderStore;
import com.owndsh.enterprise.model.persistence.ProviderConnectionStore;
import com.owndsh.enterprise.quota.application.QuotaReservationService;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.util.function.LongSupplier;

@Configuration(proxyBeanMethods = false)
@EnableConfigurationProperties(EnterpriseGatewayProperties.class)
public class EnterpriseModelGatewayConfiguration {
    @Bean
    GatewayChatRequestParser enterpriseGatewayChatRequestParser(JsonMapper jsonMapper) {
        return new GatewayChatRequestParser(jsonMapper);
    }

    @Bean
    GatewayRouteResolver enterpriseGatewayRouteResolver(
        DeviceService devices,
        BootstrapUserStore users,
        EffectiveModelResolver effectiveModels,
        ManagedModelStore models,
        ProviderStore providers,
        ProviderConnectionStore connections
    ) {
        return new GatewayRouteResolver(devices, users, effectiveModels, models, providers, connections);
    }

    @Bean
    DeepSeekUpstreamClient enterpriseDeepSeekUpstreamClient(EnterpriseGatewayProperties properties) {
        properties.validate();
        return new JdkDeepSeekUpstreamClient(properties.getMaxSseEventBytes());
    }

    @Bean
    ModelGatewayService enterpriseModelGatewayService(
        PlatformTransactionManager transactionManager,
        GatewayRouteResolver routes,
        QuotaReservationService quotas,
        DeepSeekUpstreamClient upstream,
        SecretCipher cipher,
        AuditSink audit,
        @Qualifier("enterpriseIdSupplier") LongSupplier ids,
        JsonMapper jsonMapper
    ) {
        return new ModelGatewayService(
            new TransactionTemplate(transactionManager), routes, quotas, upstream, cipher, audit, ids, jsonMapper
        );
    }
}
