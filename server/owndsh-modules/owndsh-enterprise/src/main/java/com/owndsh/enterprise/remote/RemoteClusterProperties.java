package com.owndsh.enterprise.remote;

import io.netty.util.NetUtil;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.nio.file.Files;
import java.nio.file.Path;

@ConfigurationProperties("enterprise.remote.cluster")
public record RemoteClusterProperties(boolean enabled, String address, int port, Path ca, Path certificate, Path privateKey) {
    static final String SERVICE_NAME = "owndsh-remote.internal";

    void validate() {
        if (!validAddress(address, port)) throw new IllegalArgumentException("Remote cluster requires the local Pod IP and port");
        if (!file(ca) || !file(certificate) || !file(privateKey)) {
            throw new IllegalArgumentException("Remote cluster requires a dedicated CA, certificate and private key");
        }
    }

    static boolean validAddress(String address, int port) {
        return address != null && (NetUtil.isValidIpV4Address(address) || NetUtil.isValidIpV6Address(address))
            && !address.equals("0.0.0.0") && !address.equals("::") && port > 0 && port <= 65535;
    }

    private boolean file(Path path) {
        return path != null && Files.isRegularFile(path) && Files.isReadable(path);
    }
}
