/**
 * [INPUT]: 依赖 Sa-Token 1.45 JWT/权限拦截器/mock HTTP context、Refresh Session store 与平台会话 adapter。
 * [OUTPUT]: 验证管理/本人远控 Cookie、终端信息缺失时的认证错误、独立退出、设备/成员撤销与 Remote 终端重验。
 * [POS]: owndsh-server 会话回归门禁，覆盖浏览器 Cookie 与 Desktop 长短期凭据共用的服务端生命周期。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
package com.owndsh.web.enterprise;

import cn.dev33.satoken.SaManager;
import cn.dev33.satoken.annotation.SaCheckPermission;
import cn.dev33.satoken.config.SaTokenConfig;
import cn.dev33.satoken.context.SaHolder;
import cn.dev33.satoken.context.mock.SaRequestForMock;
import cn.dev33.satoken.context.mock.SaTokenContextMockUtil;
import cn.dev33.satoken.dao.SaTokenDao;
import cn.dev33.satoken.dao.SaTokenDaoDefaultImpl;
import cn.dev33.satoken.exception.NotLoginException;
import cn.dev33.satoken.interceptor.SaInterceptor;
import cn.dev33.satoken.jwt.StpLogicJwtForSimple;
import cn.dev33.satoken.stp.StpInterface;
import cn.dev33.satoken.stp.StpLogic;
import cn.dev33.satoken.stp.StpUtil;
import cn.dev33.satoken.stp.parameter.SaLoginParameter;
import jakarta.servlet.http.Cookie;
import com.owndsh.common.satoken.utils.LoginHelper;
import com.owndsh.enterprise.auth.application.AuthFlowException;
import com.owndsh.enterprise.auth.application.PlatformSession;
import com.owndsh.enterprise.auth.EnterpriseIdentityProperties;
import com.owndsh.enterprise.auth.persistence.RefreshSessionStore;
import com.owndsh.enterprise.auth.web.AdminSessionCookie;
import com.owndsh.enterprise.common.api.EnterpriseExceptionHandler;
import com.owndsh.enterprise.remote.RemotePeerIdentity;
import com.owndsh.enterprise.remote.RemoteNettyProperties;
import com.owndsh.enterprise.remote.RemoteUpgradeAuthHandler;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.DefaultFullHttpRequest;
import io.netty.handler.codec.http.HttpMethod;
import io.netty.handler.codec.http.HttpVersion;
import com.owndsh.system.domain.vo.SysUserVo;
import com.owndsh.system.service.ISysUserService;
import com.owndsh.web.service.SysLoginService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Set;
import java.net.URI;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.ArgumentMatchers.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@Tag("dev")
class OwnDshPlatformSessionGatewayTest {
    private static final long USER_ID = 1761100000000000003L;
    private static final String LOGIN_ID = "sys_user:" + USER_ID;
    private static final String FIRST = "123e4567-e89b-42d3-a456-426614174000";
    private static final String SECOND = "123e4567-e89b-42d3-a456-426614174001";

    private SaTokenConfig previousConfig;
    private SaTokenDao previousDao;
    private StpInterface previousStpInterface;
    private StpLogic previousLogic;
    private SaTokenDaoDefaultImpl testDao;
    private StpLogic logic;
    private OwnDshPlatformSessionGateway gateway;
    private EnterpriseIdentityProperties properties;
    private RefreshSessionStore refreshSessions;

    @BeforeEach
    void setUp() {
        previousConfig = SaManager.getConfig();
        previousDao = SaManager.getSaTokenDao();
        previousStpInterface = SaManager.getStpInterface();
        previousLogic = StpUtil.getStpLogic();
        testDao = new SaTokenDaoDefaultImpl();
        testDao.init();
        SaManager.setSaTokenDao(testDao);

        SaTokenConfig config = new SaTokenConfig()
            .setTokenName("Enterprise-Device-Revocation")
            .setIsConcurrent(true)
            .setIsShare(false)
            .setTokenStyle("uuid")
            .setJwtSecretKey("enterprise-device-revocation-test-key-32-bytes")
            .setIsPrint(false);
        SaManager.setConfig(config);
        logic = new StpLogicJwtForSimple().setConfig(config);
        StpUtil.setStpLogic(logic);
        SaManager.setStpInterface(new StpInterface() {
            @Override
            public List<String> getPermissionList(Object loginId, String loginType) {
                return List.of("ent:model:read");
            }

            @Override
            public List<String> getRoleList(Object loginId, String loginType) {
                return List.of();
            }
        });

        ISysUserService users = mock(ISysUserService.class);
        SysUserVo user = mock(SysUserVo.class);
        when(users.selectUserById(USER_ID)).thenReturn(user);
        when(user.getStatus()).thenReturn("0");
        when(user.getUserType()).thenReturn("sys_user");
        properties = new EnterpriseIdentityProperties();
        properties.setPublicBaseUrl(URI.create("https://platform.example.test"));
        refreshSessions = mock(RefreshSessionStore.class);
        gateway = new OwnDshPlatformSessionGateway(
            users, mock(SysLoginService.class), properties, refreshSessions
        );
    }

    @AfterEach
    void tearDown() {
        SaTokenContextMockUtil.clearContext();
        testDao.destroy();
        StpUtil.setStpLogic(previousLogic);
        SaManager.setStpInterface(previousStpInterface);
        SaManager.setSaTokenDao(previousDao);
        SaManager.setConfig(previousConfig);
    }

    @Test
    void readsTheFixedAdminCookieWithoutEnablingGenericSaTokenCookies() {
        SaTokenContextMockUtil.setMockContext();
        String token = logic.createLoginSession(LOGIN_ID, admin("browser-session"));
        ((SaRequestForMock) SaHolder.getRequest()).cookieMap.put(AdminSessionCookie.name(properties.getPublicBaseUrl()), token);

        PlatformSession session = gateway.current();

        assertThat(session.userId()).isEqualTo(USER_ID);
        assertThat(session.client().clientId()).isEqualTo("enterprise-admin");
        assertThat(session.deviceType()).isEqualTo("console");
        assertThat(session.deviceId()).isEqualTo("browser-session");
    }

    @Test
    void readsTheHttpDeploymentCookie() {
        properties.setPublicBaseUrl(URI.create("http://platform.example.test:8080"));
        SaTokenContextMockUtil.setMockContext();
        String token = logic.createLoginSession(LOGIN_ID, admin("browser-session"));
        ((SaRequestForMock) SaHolder.getRequest()).cookieMap.put(AdminSessionCookie.INSECURE_NAME, token);

        assertThat(gateway.current().userId()).isEqualTo(USER_ID);
    }

    @Test
    void reportsAnAccessTokenWithoutItsTerminalAsUnauthorized() {
        String token = logic.createLoginSession(LOGIN_ID, device(FIRST)
            .setExtra(LoginHelper.USER_KEY, USER_ID).setExtra(LoginHelper.CLIENT_KEY, "dsh-desktop"));
        testDao.deleteSession(logic.splicingKeySession(LOGIN_ID));
        SaTokenContextMockUtil.setMockContext();
        StpUtil.setTokenValueToStorage(token);

        AuthFlowException error = catchThrowableOfType(gateway::current, AuthFlowException.class);

        assertThat(logic.getLoginIdByToken(token)).isEqualTo(LOGIN_ID);
        assertThat(error).isNotNull();
        assertThat(error.code()).isEqualTo("ENT_AUTH_REQUIRED");
        var response = new EnterpriseExceptionHandler().authFlow(error, new MockHttpServletRequest());
        assertThat(response.getStatusCode().value()).isEqualTo(401);
    }

    @Test
    void exposesTheFixedAdminCookieBeforePermissionAnnotationsRun() throws Exception {
        SaTokenContextMockUtil.setMockContext();
        String token = logic.createLoginSession(LOGIN_ID, admin("browser-session"));
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new SecuredAdminController())
            .addInterceptors(new SaInterceptor())
            .addFilters(new AdminSessionCookieFilter(properties))
            .build();

        mvc.perform(get("/enterprise/admin/v1/providers")
                .cookie(new Cookie(AdminSessionCookie.name(properties.getPublicBaseUrl()), token)))
            .andExpect(status().isOk())
            .andExpect(content().string("ok"));
    }

    @Test
    void exposesConsoleCookieBeforeTheOwnedRemoteControllerRuns() throws Exception {
        SaTokenContextMockUtil.setMockContext();
        String token = logic.createLoginSession(LOGIN_ID, admin("admin-" + UUID.randomUUID()));
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new SecuredAdminController())
            .addFilters(new AdminSessionCookieFilter(properties)).build();
        mvc.perform(get("/enterprise/console/v1/remote/devices")
            .cookie(new Cookie(AdminSessionCookie.name(properties.getPublicBaseUrl()), token)))
            .andExpect(status().isOk()).andExpect(content().string("ok"));
    }

    @Test
    void logsOutClientAndBrowserIndependently() {
        String browser = logic.createLoginSession(LOGIN_ID, admin("browser-session"));
        String client = logic.createLoginSession(LOGIN_ID, device(FIRST)
            .setExtra(LoginHelper.USER_KEY, USER_ID).setExtra(LoginHelper.CLIENT_KEY, "dsh-desktop"));
        String otherClient = logic.createLoginSession(LOGIN_ID, device(SECOND));
        SaTokenContextMockUtil.setMockContext();
        ((SaRequestForMock) SaHolder.getRequest()).cookieMap.put(AdminSessionCookie.name(properties.getPublicBaseUrl()), browser);
        StpUtil.setTokenValueToStorage(client);

        gateway.logoutCurrent();

        assertThat(logic.getLoginIdByToken(browser)).isEqualTo(LOGIN_ID);
        assertThat(logic.getLoginIdByToken(otherClient)).isEqualTo(LOGIN_ID);
        assertThat(logic.getTokenValueListByLoginId(LOGIN_ID)).doesNotContain(client);
        verify(refreshSessions).revokeInstallation(eq(properties.getTenantId()), eq(USER_ID),
            eq(com.owndsh.enterprise.auth.domain.PlatformClient.DSH_DESKTOP), eq(UUID.fromString(FIRST)),
            eq(com.owndsh.enterprise.auth.domain.RefreshSession.RevocationReason.LOGOUT), any());

        SaTokenContextMockUtil.setMockContext();
        ((SaRequestForMock) SaHolder.getRequest()).cookieMap.put(AdminSessionCookie.name(properties.getPublicBaseUrl()), browser);
        assertThat(gateway.current().client().clientId()).isEqualTo("enterprise-admin");
        gateway.logoutCurrent();

        assertThat(logic.getTokenValueListByLoginId(LOGIN_ID)).containsExactly(otherClient);
        verifyNoMoreInteractions(refreshSessions);
    }

    @Test
    void preservesDeviceRevocationReasonWithoutInvalidatingAnotherDevice() {
        String firstToken = logic.createLoginSession(LOGIN_ID, device(FIRST));
        String secondToken = logic.createLoginSession(LOGIN_ID, device(SECOND));

        gateway.revokeHarnessDevice(USER_ID, FIRST);

        assertThat(logic.getLoginIdNotHandle(firstToken))
            .isEqualTo(NotLoginException.KICK_OUT);
        assertThat(logic.getTokenSessionByToken(firstToken, false))
            .isNotNull()
            .extracting(session -> session.get(OwnDshPlatformSessionGateway.DEVICE_REVOKED_MARKER))
            .isEqualTo(true);
        assertThat(logic.getTokenValueListByLoginId(LOGIN_ID)).containsExactly(secondToken);
        assertThat(logic.getLoginIdByToken(secondToken)).isEqualTo(LOGIN_ID);

        NotLoginException revoked = kicked(firstToken);
        assertThat(OwnDshPlatformSessionGateway.isRevokedDeviceToken(logic, firstToken, revoked)).isTrue();

        logic.kickoutByTokenValue(secondToken);
        assertThat(OwnDshPlatformSessionGateway.isRevokedDeviceToken(
            logic,
            secondToken,
            kicked(secondToken)
        )).isFalse();
    }

    @Test
    void authenticatesRemoteBearerByTokenLookup() {
        String token = logic.createLoginSession(LOGIN_ID, device(FIRST));
        OwnDshRemotePeerAuthenticator authenticator = new OwnDshRemotePeerAuthenticator(properties);

        RemotePeerIdentity identity = authenticator.authenticate(token).orElseThrow();

        assertThat(identity.tenantId()).isEqualTo(properties.getTenantId());
        assertThat(identity.actorId()).isEqualTo(USER_ID);
        assertThat(identity.deviceType()).isEqualTo("harness");
        assertThat(identity.deviceId()).isEqualTo(FIRST);
    }

    @Test
    void remoteAuthenticatorRejectsRevokedTokenButKeepsOtherInstallation() {
        String firstToken = logic.createLoginSession(LOGIN_ID, device(FIRST));
        String secondToken = logic.createLoginSession(LOGIN_ID, device(SECOND));
        OwnDshRemotePeerAuthenticator authenticator = new OwnDshRemotePeerAuthenticator(properties);
        assertThat(authenticator.authenticate(firstToken)).isPresent();
        gateway.revokeHarnessDevice(USER_ID, FIRST);
        assertThat(authenticator.authenticate(firstToken)).isEmpty();
        assertThat(authenticator.authenticate(secondToken)).isPresent();
        logic.logoutByTokenValue(secondToken);
        assertThat(authenticator.authenticate(secondToken)).isEmpty();
    }

    @Test
    void remoteConsoleSessionRevalidationRejectsLogoutAndExpiryButPreservesOtherLogin() throws InterruptedException {
        String sessionId = "admin-" + UUID.randomUUID();
        String browser = logic.createLoginSession(LOGIN_ID, admin(sessionId));
        String otherBrowser = logic.createLoginSession(LOGIN_ID, admin("admin-" + UUID.randomUUID()));
        OwnDshRemotePeerAuthenticator authenticator = new OwnDshRemotePeerAuthenticator(properties);
        assertThat(authenticator.authenticate(browser)).contains(new RemotePeerIdentity(properties.getTenantId(), USER_ID, "console", sessionId));
        String origin = properties.getPublicBaseUrl().toString();
        EmbeddedChannel carrier = new EmbeddedChannel(new RemoteUpgradeAuthHandler(
            new RemoteNettyProperties(), authenticator, Set.of(origin), AdminSessionCookie.name(properties.getPublicBaseUrl())));
        var upgrade = new DefaultFullHttpRequest(HttpVersion.HTTP_1_1, HttpMethod.GET, "/remote/ws");
        upgrade.headers().set("Cookie", AdminSessionCookie.name(properties.getPublicBaseUrl()) + "=" + browser);
        upgrade.headers().set("Origin", origin);
        assertThat(carrier.writeInbound(upgrade)).isTrue();
        ((DefaultFullHttpRequest) carrier.readInbound()).release();
        var revalidate = carrier.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).get();
        assertThat(revalidate.getAsBoolean()).isTrue();
        logic.logoutByTokenValue(browser);
        assertThat(authenticator.authenticate(browser)).isEmpty();
        assertThat(revalidate.getAsBoolean()).isFalse();
        carrier.finishAndReleaseAll();
        assertThat(authenticator.authenticate(otherBrowser)).isPresent();
        String expiring = logic.createLoginSession(LOGIN_ID, admin("admin-" + UUID.randomUUID()).setTimeout(1));
        assertThat(authenticator.authenticate(expiring)).isPresent();
        Thread.sleep(1100);
        assertThat(authenticator.authenticate(expiring)).isEmpty();
        assertThat(authenticator.authenticate(otherBrowser)).isPresent();
    }

    @Test
    void rejectsConsoleTerminalWithAnotherPublicClient() {
        String token = logic.createLoginSession(LOGIN_ID,
            admin("admin-" + UUID.randomUUID()).setExtra(LoginHelper.CLIENT_KEY, "dsh-desktop"));
        assertThat(new OwnDshRemotePeerAuthenticator(properties).authenticate(token)).isEmpty();
    }

    @Test
    void revokesEverySessionForOneMember() {
        String firstToken = logic.createLoginSession(LOGIN_ID, device(FIRST));
        String secondToken = logic.createLoginSession(LOGIN_ID, device(SECOND));

        gateway.revokeUser(USER_ID);

        assertThat(logic.getTokenValueListByLoginId(LOGIN_ID)).isEmpty();
        assertThat(logic.getLoginIdNotHandle(firstToken)).isEqualTo(NotLoginException.KICK_OUT);
        assertThat(logic.getLoginIdNotHandle(secondToken)).isEqualTo(NotLoginException.KICK_OUT);
    }

    private static SaLoginParameter device(String deviceId) {
        return SaLoginParameter.create()
            .setDeviceType("harness")
            .setDeviceId(deviceId)
            .setIsConcurrent(true)
            .setIsShare(false)
            .setTimeout(12 * 60 * 60);
    }

    private static SaLoginParameter admin(String deviceId) {
        return device(deviceId)
            .setDeviceType("console")
            .setExtra(LoginHelper.USER_KEY, USER_ID)
            .setExtra(LoginHelper.CLIENT_KEY, "enterprise-admin");
    }

    private static NotLoginException kicked(String token) {
        return NotLoginException.newInstance(
            StpUtil.TYPE,
            NotLoginException.KICK_OUT,
            NotLoginException.KICK_OUT_MESSAGE,
            token
        );
    }

    @RestController
    private static final class SecuredAdminController {
        @GetMapping("/enterprise/console/v1/remote/devices")
        String ownedRemoteDevices() {
            StpUtil.checkLogin();
            return "ok";
        }

        @GetMapping("/enterprise/admin/v1/providers")
        @SaCheckPermission("ent:model:read")
        String providers() {
            return "ok";
        }
    }
}
