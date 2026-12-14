package com.owndsh.enterprise.auth;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
/**
 * 企业身份部署配置。
 */
@ConfigurationProperties(prefix = "enterprise")
public final class EnterpriseIdentityProperties {
    private String tenantId = "000000";
    private URI publicBaseUrl;
    private final List<URI> consoleDevOrigins = new ArrayList<>();
    private final Crypto crypto = new Crypto();
    private final Auth auth = new Auth();

    public String getTenantId() {
        return tenantId;
    }

    public void setTenantId(String tenantId) {
        this.tenantId = tenantId;
    }

    public URI getPublicBaseUrl() {
        return publicBaseUrl;
    }

    public void setPublicBaseUrl(URI publicBaseUrl) {
        this.publicBaseUrl = publicBaseUrl;
    }

    /** 管理端本地调试 origin（仅 loopback+显式端口，经 ConsoleDevOrigins 启动校验），生产留空。 */
    public List<URI> getConsoleDevOrigins() {
        return consoleDevOrigins;
    }

    public void setConsoleDevOrigins(List<URI> consoleDevOrigins) {
        if (consoleDevOrigins != null) {
            this.consoleDevOrigins.clear();
            this.consoleDevOrigins.addAll(consoleDevOrigins);
        }
    }

    public Crypto getCrypto() {
        return crypto;
    }

    public Auth getAuth() {
        return auth;
    }

    public static final class Crypto {
        private String masterKey;

        public String getMasterKey() {
            return masterKey;
        }

        public void setMasterKey(String masterKey) {
            this.masterKey = masterKey;
        }
    }

    public static final class Auth {
        private boolean allowInsecureOidc;

        public boolean isAllowInsecureOidc() {
            return allowInsecureOidc;
        }

        public void setAllowInsecureOidc(boolean allowInsecureOidc) {
            this.allowInsecureOidc = allowInsecureOidc;
        }
    }
}
