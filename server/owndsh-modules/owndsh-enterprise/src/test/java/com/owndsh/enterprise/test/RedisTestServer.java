package com.owndsh.enterprise.test;

import org.redisson.Redisson;
import org.redisson.api.RedissonClient;
import org.redisson.config.Config;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.utility.DockerImageName;

public final class RedisTestServer {
    private static final GenericContainer<?> REDIS = new GenericContainer<>(
        DockerImageName.parse("redis:8-alpine")
    ).withExposedPorts(6379);

    static {
        REDIS.start();
    }

    private RedisTestServer() {
    }

    public static RedissonClient client() {
        Config config = new Config();
        config.useSingleServer().setAddress(
            "redis://" + REDIS.getHost() + ":" + REDIS.getMappedPort(6379)
        );
        return Redisson.create(config);
    }
}
