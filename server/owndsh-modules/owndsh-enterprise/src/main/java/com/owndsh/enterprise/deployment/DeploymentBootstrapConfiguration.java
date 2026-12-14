package com.owndsh.enterprise.deployment;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.function.LongSupplier;

@Configuration(proxyBeanMethods = false)
@Profile("deploy")
@EnableConfigurationProperties(DeploymentBootstrapProperties.class)
public class DeploymentBootstrapConfiguration {
    @Bean
    DeploymentBootstrapService deploymentBootstrapService(
        JdbcTemplate jdbcTemplate,
        PlatformTransactionManager transactionManager,
        @Qualifier("enterpriseIdSupplier") LongSupplier ids,
        DeploymentBootstrapProperties properties
    ) {
        return new DeploymentBootstrapService(
            jdbcTemplate,
            new TransactionTemplate(transactionManager),
            ids,
            properties.getUsername(),
            properties.getPassword()
        );
    }

    @Bean
    ApplicationRunner deploymentBootstrapRunner(DeploymentBootstrapService bootstrap) {
        return arguments -> bootstrap.initialize();
    }
}
