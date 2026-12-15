package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.auth.application.PlatformSession;
import com.owndsh.enterprise.auth.domain.PlatformClient;
import com.owndsh.enterprise.auth.web.EnterpriseRequestContext;
import com.owndsh.enterprise.device.application.DeviceAccessException;
import com.owndsh.enterprise.device.application.DeviceCallContext;
import com.owndsh.enterprise.device.domain.DeviceStatus;
import com.owndsh.enterprise.remote.application.RemoteControlService;
import com.owndsh.enterprise.remote.application.RemoteTicketRequest;
import com.owndsh.enterprise.remote.persistence.JdbcRemoteDeviceStore;
import com.owndsh.enterprise.remote.persistence.RemoteAuditTrail;
import com.owndsh.enterprise.revision.RevisionConflictException;
import com.owndsh.enterprise.remote.domain.RemoteControlException;
import com.owndsh.enterprise.test.PostgresTestDatabase;
import com.owndsh.enterprise.test.RedisTestServer;
import io.netty.channel.embedded.EmbeddedChannel;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.redisson.api.RedissonClient;
import org.redisson.client.codec.StringCodec;
import tools.jackson.databind.json.JsonMapper;

import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicLong;

import static com.owndsh.enterprise.remote.RemoteGatewayFixture.handshake;
import static com.owndsh.enterprise.remote.RemoteGatewayFixture.hello;
import static com.owndsh.enterprise.remote.RemoteGatewayFixture.read;
import static com.owndsh.enterprise.remote.RemoteGatewayFixture.send;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Tag("dev")
class RemoteControlServiceIntegrationTest {
    private static final String TENANT = "tenant-a";
    private static final long OWNER = 2_001_100_000_000_000_003L;
    private static final long OTHER = 2_001_100_000_000_000_004L;
    private static final long HOST = 9_001_001L;
    private static final long SOURCE = 9_001_002L;
    private static final long FOREIGN = 9_001_003L;
    private static final long OTHER_TENANT = 9_001_004L;
    private static final long UNPINNED = 9_001_005L;
    private static final UUID HOST_INSTALL = UUID.fromString("123e4567-e89b-42d3-a456-426614174010");
    private static final UUID SOURCE_INSTALL = UUID.fromString("123e4567-e89b-42d3-a456-426614174011");
    private static final String CONTROLLER = "ctl_01ARZ3NDEKTSV4RRFFQ69G5FAV";
    private static final String HOST_KEY = key((byte) 1);
    private static final String CONTROLLER_KEY = key((byte) 2);
    private static final String LEASE = "lease_01ARZ3NDEKTSV4RR";
    private static final RedissonClient REDIS = RedisTestServer.client();
    private static final AtomicLong AUDIT_IDS = new AtomicLong();
    private static final JsonMapper JSON = JsonMapper.builder().findAndAddModules().build();

    @AfterAll static void closeRedis() { REDIS.shutdown(); }

    @Test
    void hidesRevokedDevicesBeforeOwnerPaginationAndRetainsOfflineDevicesAndDiagnosticHistory() {
        Fixture f = fixture("remote_directory_revoked");
        f.database.jdbc().update("update ent_device set status = 'REVOKED', revoked_at = now() where id = ?", HOST);
        f.database.jdbc().update("update ent_remote_device_config set remote_enabled = false, presence_state = 'SIGNED_OUT' where device_id = ?", UNPINNED);

        PlatformSession browser = console(OWNER, "admin-" + UUID.randomUUID());
        assertThat(f.service.listConsoleOwned(admin(OWNER), browser, 0, 1))
            .extracting(value -> value.deviceId()).containsExactly(SOURCE);
        assertThat(f.service.listConsoleOwned(admin(OWNER), browser, SOURCE, 1))
            .extracting(value -> value.deviceId()).containsExactly(UNPINNED);
        assertThat(f.service.listOwned(employee(), 0, 100))
            .extracting(value -> value.deviceId()).containsExactly(UNPINNED);
        assertThat(f.service.list(admin(OWNER), 0, 100))
            .extracting(value -> value.deviceId()).contains(HOST);
        assertThat(f.store.find(TENANT, HOST, Instant.now()).orElseThrow().status()).isEqualTo(DeviceStatus.REVOKED);
    }

    @Test
    void pairedLeaseChecksExactIdentitiesAndCannotOutliveDeviceAuthorization() {
        Fixture f = fixture("remote_paired");
        var host = peer(OWNER, HOST_INSTALL);
        var client = peer(OWNER, SOURCE_INSTALL);
        var ticket = f.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request());
        var grant = f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(),
            CONTROLLER, CONTROLLER_KEY, client).orElseThrow();
        var access = new RemoteGatewayAuthorizer.RelayAccess(grant, host, client);
        assertThat(f.service.pendingRelay(access)).isTrue();
        assertThat(f.service.relayLifetime(access)).isZero();
        for (var invalid : List.of(
            new RemoteGatewayAuthorizer.RelayAccess(grant, client, client),
            new RemoteGatewayAuthorizer.RelayAccess(grant, host, host),
            new RemoteGatewayAuthorizer.RelayAccess(grant, peer(OTHER, HOST_INSTALL), client),
            new RemoteGatewayAuthorizer.RelayAccess(grant, host, peer(OTHER, SOURCE_INSTALL)))) {
            assertThat(f.service.pendingRelay(invalid)).isFalse();
            assertThat(f.service.acquireRelayLease(invalid, LEASE, 60)).isEmpty();
        }
        assertThat(f.service.acquireRelayLease(access, LEASE, 60)).isPresent();
        assertThat(f.service.acquireRelayLease(access, LEASE, 60)).isEmpty();
        assertThat(f.service.relayLifetime(access)).isPositive();
        f.database.jdbc().update("update ent_device set status = 'REVOKED', revoked_at = now() where id = ?", SOURCE);
        assertThat(f.service.relayLifetime(access)).isZero();
    }

    @Test
    void scopesEmployeeDevicesTicketsAndPinsToCurrentOwnerAndInstallation() {
        Fixture f = fixture("remote_owned");
        assertThat(f.service.listOwned(employee(), 0, 100)).extracting(value -> value.deviceId()).containsExactly(HOST, UNPINNED);
        assertThatThrownBy(() -> f.service.createTicket(admin(OTHER), HOST, UUID.randomUUID(), request()))
            .isInstanceOfSatisfying(RemoteControlException.class, e -> assertThat(e.code()).isEqualTo("ENT_PERMISSION_DENIED"));
        assertThatThrownBy(() -> f.service.createEmployeeTicket(employee(), SOURCE, UUID.randomUUID(), request()))
            .isInstanceOf(RemoteControlException.class);
        assertThatThrownBy(() -> f.service.createEmployeeTicket(employee(), FOREIGN, UUID.randomUUID(), request()))
            .isInstanceOf(RemoteControlException.class);
        assertThatThrownBy(() -> f.service.createEmployeeTicket(employee(), OTHER_TENANT, UUID.randomUUID(), request()))
            .isInstanceOf(RemoteControlException.class);
        assertThatThrownBy(() -> f.service.createEmployeeTicket(employee(), UNPINNED, UUID.randomUUID(), request()))
            .isInstanceOfSatisfying(RemoteControlException.class, e -> assertThat(e.code()).isEqualTo("ENT_REMOTE_UNAVAILABLE"));
        assertThat(f.service.authorizePeer(peer(OWNER, HOST_INSTALL), "host", Long.toString(HOST), HOST_KEY)).isTrue();
        assertThat(f.service.authorizePeer(peer(OWNER, HOST_INSTALL), "host", Long.toString(HOST), CONTROLLER_KEY)).isFalse();
        assertThat(f.service.authorizePeer(peer(OTHER, HOST_INSTALL), "host", Long.toString(HOST), HOST_KEY)).isFalse();
        assertThat(f.service.authorizePeer(peer(OWNER, SOURCE_INSTALL), "host", Long.toString(HOST), HOST_KEY)).isFalse();
        assertThat(f.service.authorizePeer(new RemotePeerIdentity(TENANT, OWNER, "console", SOURCE_INSTALL.toString()), "controller", CONTROLLER, CONTROLLER_KEY)).isFalse();
        assertThat(f.store.identityPublicKey(TENANT, HOST)).contains(HOST_KEY);
        assertThat(f.database.jdbc().queryForObject("select identity_key_revision from ent_remote_device_config where device_id = ?", Long.class, HOST)).isEqualTo(1);
        UUID idempotency = UUID.randomUUID();
        var ticket = f.service.createEmployeeTicket(employee(), HOST, idempotency, request());
        assertThat(ticket.hostPublicKey()).isEqualTo(HOST_KEY);
        assertThat(f.service.createEmployeeTicket(employee(), HOST, idempotency, request())).isEqualTo(ticket);
        assertThat(f.service.acquireLease(ticket.linkId(), LEASE, 60)).isEmpty();
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, peer(OTHER, SOURCE_INSTALL))).isEmpty();
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, HOST_KEY, peer(OWNER, SOURCE_INSTALL))).isEmpty();
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, peer(OWNER, HOST_INSTALL))).isEmpty();
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, peer(OWNER, SOURCE_INSTALL))).isPresent();
        assertThatThrownBy(() -> f.service.createEmployeeTicket(employee(), HOST, idempotency, request()))
            .isInstanceOfSatisfying(RemoteControlException.class, e -> assertThat(e.code()).isEqualTo("ENT_REMOTE_TICKET_EXPIRED"));
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, peer(OWNER, SOURCE_INSTALL))).isEmpty();
        assertThat(f.service.acquireLease(ticket.linkId(), LEASE, 60)).isPresent();
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isTrue();
        REDIS.getBucket("remote:link:" + ticket.linkId()).expire(Duration.ofSeconds(1));
        REDIS.getBucket("remote:consumed:" + ticket.linkId()).expire(Duration.ofSeconds(1));
        assertThat(f.service.renewLease(ticket.linkId(), LEASE, 60)).isTrue();
        assertThat(REDIS.getBucket("remote:link:" + ticket.linkId()).remainTimeToLive()).isGreaterThan(60_000L);
        assertThat(REDIS.getBucket("remote:consumed:" + ticket.linkId()).remainTimeToLive()).isGreaterThan(60_000L);
        assertThatThrownBy(() -> f.service.revokeLease(admin(OTHER), ticket.linkId(), 0)).isInstanceOf(RemoteControlException.class);
        assertThatThrownBy(() -> f.service.revokeLease(admin(OWNER), ticket.linkId(), 1))
            .isInstanceOfSatisfying(RevisionConflictException.class, e -> assertThat(e.currentRevision()).isZero());
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isTrue();
        assertThat(f.service.revokeLease(admin(OWNER), ticket.linkId(), 0).epoch()).isEqualTo(1);
        assertThat(f.database.jdbc().queryForList(
            "select action from ent_remote_audit_event where link_id = ? order by id", String.class, ticket.linkId()))
            .containsExactly("TICKET_ISSUED", "LEASE_REVOKED");
        assertThat(f.service.renewLease(ticket.linkId(), LEASE, 60)).isFalse();
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isFalse();
        assertThat(f.service.acquireLease(ticket.linkId(), LEASE, 60)).isEmpty();
        f.database.jdbc().update("update ent_device set status = 'REVOKED', revoked_at = now() where id = ?", SOURCE);
        assertThatThrownBy(() -> f.service.listOwned(employee(), 0, 100)).isInstanceOf(DeviceAccessException.class);
    }

    @Test
    void persistsExactlyOneKeyDuringConcurrentFirstUseAndAcrossNewService() throws Exception {
        Fixture f = fixture("remote_pin");
        UUID installation = f.store.find(TENANT, UNPINNED, Instant.now()).orElseThrow().installationId();
        assertThat(f.service.authorizePeer(peer(OWNER, installation), "host", Long.toString(UNPINNED), null)).isFalse();
        CountDownLatch start = new CountDownLatch(1);
        try (var executor = Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> { start.await(); return f.service.authorizePeer(peer(OWNER, installation), "host", Long.toString(UNPINNED), HOST_KEY); });
            var second = executor.submit(() -> { start.await(); return f.service.authorizePeer(peer(OWNER, installation), "host", Long.toString(UNPINNED), CONTROLLER_KEY); });
            start.countDown();
            assertThat(List.of(first.get(), second.get())).containsExactlyInAnyOrder(true, false);
        }
        String pinned = f.store.identityPublicKey(TENANT, UNPINNED).orElseThrow();
        RemoteControlService restarted = service(f.store, f.database);
        assertThat(restarted.authorizePeer(peer(OWNER, installation), "host", Long.toString(UNPINNED), pinned)).isTrue();
        assertThat(restarted.authorizePeer(peer(OWNER, installation), "host", Long.toString(UNPINNED), pinned.equals(HOST_KEY) ? CONTROLLER_KEY : HOST_KEY)).isFalse();
        assertThat(f.database.jdbc().queryForObject("select identity_key_revision from ent_remote_device_config where device_id = ?", Long.class, UNPINNED)).isEqualTo(1);
    }

    @Test
    void deviceRevocationAndRemoteDisableFenceExistingLease() {
        Fixture f = fixture("remote_fence");
        var ticket = f.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request());
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, peer(OWNER, SOURCE_INSTALL))).isPresent();
        assertThat(f.service.acquireLease(ticket.linkId(), LEASE, 60)).isPresent();
        f.service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", false, "[\"remote.connect\"]", Instant.MAX.getEpochSecond());
        assertThat(f.service.renewLease(ticket.linkId(), LEASE, 60)).isFalse();
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isFalse();
        f.service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[\"remote.connect\"]", 0);
        assertThat(f.service.get(admin(OWNER), HOST).online()).isTrue();
        f.database.jdbc().update("update ent_device set status = 'REVOKED', revoked_at = now() where id = ?", SOURCE);
        assertThat(f.service.renewLease(ticket.linkId(), LEASE, 60)).isFalse();
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isFalse();
        assertThat(f.service.authorizePeer(peer(OWNER, SOURCE_INSTALL), "controller", CONTROLLER, CONTROLLER_KEY)).isFalse();
    }

    @Test
    void revokedUnconsumedTicketCannotBeConsumedAndExpiredLeaseCannotReturn() throws InterruptedException {
        Fixture f = fixture("remote_expire");
        var ticket = f.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request());
        f.service.revokeLease(admin(OWNER), ticket.linkId(), 0);
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, peer(OWNER, SOURCE_INSTALL))).isEmpty();
        var active = f.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request());
        f.service.consumeTicket(active.ticket(), active.linkId(), active.deviceId(), CONTROLLER, CONTROLLER_KEY, peer(OWNER, SOURCE_INSTALL));
        assertThat(f.service.acquireLease(active.linkId(), LEASE, 1)).isPresent();
        REDIS.getBucket("remote:lease:" + active.linkId(), StringCodec.INSTANCE).expire(Duration.ofMillis(1));
        Thread.sleep(10);
        assertThat(f.service.isLeaseActive(active.linkId(), LEASE)).isFalse();
        assertThat(f.service.renewLease(active.linkId(), LEASE, 60)).isFalse();
        assertThat(f.service.acquireLease(active.linkId(), LEASE, 60)).isEmpty();
    }

    @Test
    void pinnedKeyMustMatchCurrentAuthenticatedReadyHost() {
        Fixture f = fixture("remote_live_key");
        f.service.updatePresence(Long.toString(HOST), null, "READY", true, "[\"remote.connect\"]", 0);
        assertThatThrownBy(() -> f.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request()))
            .isInstanceOfSatisfying(RemoteControlException.class, e -> assertThat(e.code()).isEqualTo("ENT_REMOTE_UNAVAILABLE"));
        f.service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[\"remote.connect\"]", 0);
        assertThat(f.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request()).hostPublicKey()).isEqualTo(HOST_KEY);
        f.service.removePresence(Long.toString(HOST), false);
        assertThatThrownBy(() -> f.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request())).isInstanceOf(RemoteControlException.class);
    }

    @Test
    void consoleControlsOnlyOwnedHostsAndBindsTicketToOneBrowserLogin() {
        Fixture f = fixture("remote_console");
        String sessionId = "admin-" + UUID.randomUUID();
        PlatformSession browser = console(OWNER, sessionId);
        RemotePeerIdentity controller = new RemotePeerIdentity(TENANT, OWNER, "console", sessionId);
        assertThat(f.service.listConsoleOwned(admin(OWNER), browser, 0, 100)).extracting(value -> value.deviceId())
            .containsExactly(HOST, SOURCE, UNPINNED);
        assertThat(f.service.authorizePeer(controller, "controller", CONTROLLER, CONTROLLER_KEY)).isTrue();
        assertThat(f.service.authorizePeer(controller, "host", Long.toString(HOST), HOST_KEY)).isFalse();
        assertThat(f.service.isPeerActive(controller, "host", Long.toString(HOST), HOST_KEY)).isFalse();
        assertThatThrownBy(() -> f.service.createConsoleTicket(admin(OWNER), browser, FOREIGN, UUID.randomUUID(), request()))
            .isInstanceOfSatisfying(RemoteControlException.class, e -> assertThat(e.code()).isEqualTo("ENT_PERMISSION_DENIED"));
        assertThatThrownBy(() -> f.service.createConsoleTicket(admin(OWNER), browser, OTHER_TENANT, UUID.randomUUID(), request()))
            .isInstanceOf(RemoteControlException.class);
        UUID idempotency = UUID.randomUUID();
        var ticket = f.service.createConsoleTicket(admin(OWNER), browser, HOST, idempotency, request());
        assertThat(ticket.hostPublicKey()).isEqualTo(HOST_KEY);
        assertThat(f.service.createConsoleTicket(admin(OWNER), browser, HOST, idempotency, request())).isEqualTo(ticket);
        assertThatThrownBy(() -> f.service.createConsoleTicket(admin(OWNER), console(OWNER, "admin-" + UUID.randomUUID()), HOST, idempotency, request()))
            .isInstanceOfSatisfying(RemoteControlException.class, e -> assertThat(e.code()).isEqualTo("ENT_IDEMPOTENCY_CONFLICT"));
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY,
            new RemotePeerIdentity(TENANT, OWNER, "console", "admin-" + UUID.randomUUID()))).isEmpty();
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY,
            new RemotePeerIdentity(TENANT, OTHER, "console", sessionId))).isEmpty();
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY,
            peer(OWNER, SOURCE_INSTALL))).isEmpty();
        var bound = f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, controller).orElseThrow();
        assertThat(bound.controllerKind()).isEqualTo(com.owndsh.enterprise.remote.domain.RemoteTicketState.ControllerKind.CONSOLE);
        assertThat(bound.controllerSessionId()).isEqualTo(sessionId);
        assertThat(bound.controllerInstallationId()).isNull();
        assertThat(f.service.acquireLease(ticket.linkId(), LEASE, 60)).isPresent();
        assertThat(f.service.renewLease(ticket.linkId(), LEASE, 60)).isTrue();
        assertThat(f.service.resumeGrant(ticket.linkId(), LEASE, ticket.deviceId(), HOST_KEY, CONTROLLER, CONTROLLER_KEY, controller)).isPresent();
        assertThat(f.service.resumeGrant(ticket.linkId(), LEASE, ticket.deviceId(), HOST_KEY, CONTROLLER, CONTROLLER_KEY,
            new RemotePeerIdentity(TENANT, OWNER, "console", "admin-" + UUID.randomUUID()))).isEmpty();
        assertThat(f.service.resumeGrant(ticket.linkId(), LEASE, ticket.deviceId(), HOST_KEY, CONTROLLER, CONTROLLER_KEY,
            peer(OWNER, SOURCE_INSTALL))).isEmpty();
        f.database.jdbc().update("update ent_device set user_id = ? where id = ?", OTHER, HOST);
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isFalse();
    }

    @Test
    void consoleCannotConsumeHarnessTicketOrRetainLeaseAfterHostCapabilityOrPinChanges() {
        Fixture f = fixture("remote_console_fence");
        String sessionId = "admin-" + UUID.randomUUID();
        RemotePeerIdentity controller = new RemotePeerIdentity(TENANT, OWNER, "console", sessionId);
        var harness = f.service.createTicket(admin(OWNER), HOST, UUID.randomUUID(), request());
        assertThat(f.service.consumeTicket(harness.ticket(), harness.linkId(), harness.deviceId(), CONTROLLER, CONTROLLER_KEY, controller)).isEmpty();
        assertThat(f.service.consumeTicket(harness.ticket(), harness.linkId(), harness.deviceId(), CONTROLLER, CONTROLLER_KEY, peer(OWNER, SOURCE_INSTALL))).isPresent();
        var ticket = f.service.createConsoleTicket(admin(OWNER), console(OWNER, sessionId), HOST, UUID.randomUUID(), request());
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, controller)).isPresent();
        assertThat(f.service.acquireLease(ticket.linkId(), LEASE, 60)).isPresent();
        f.service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[]", 0);
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isFalse();
        f.service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[\"remote.connect\"]", 0);
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isTrue();
        f.database.jdbc().update("update ent_remote_device_config set identity_public_key = ? where device_id = ?",
            Base64.getUrlDecoder().decode(CONTROLLER_KEY), HOST);
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isFalse();
    }

    @Test
    void consoleOwnerGuardAndGatewayRevocationUseDurableFacts() {
        Fixture f = fixture("remote_console_disconnect");
        String sessionId = "admin-" + UUID.randomUUID();
        PlatformSession browser = console(OWNER, sessionId);
        f.service.requireConsoleOwner(admin(OWNER), browser, HOST);
        assertThatThrownBy(() -> f.service.requireConsoleOwner(admin(OWNER), browser, FOREIGN))
            .isInstanceOfSatisfying(RemoteControlException.class, error -> assertThat(error.code()).isEqualTo("ENT_PERMISSION_DENIED"));
        assertThatThrownBy(() -> f.service.requireConsoleOwner(admin(OWNER), browser, OTHER_TENANT))
            .isInstanceOfSatisfying(RemoteControlException.class, error -> assertThat(error.code()).isEqualTo("ENT_RESOURCE_NOT_FOUND"));
        var ticket = f.service.createConsoleTicket(admin(OWNER), browser, HOST, UUID.randomUUID(), request());
        var controller = new RemotePeerIdentity(TENANT, OWNER, "console", sessionId);
        assertThat(f.service.consumeTicket(ticket.ticket(), ticket.linkId(), ticket.deviceId(), CONTROLLER, CONTROLLER_KEY, controller)).isPresent();
        assertThat(f.service.acquireLease(ticket.linkId(), LEASE, 60)).isPresent();
        new RemoteControlGatewayAuthorizer(f.service).revokeLink(ticket.linkId());
        assertThat(f.service.isLinkActive(ticket.linkId())).isFalse();
        assertThat(f.service.isLeaseActive(ticket.linkId(), LEASE)).isFalse();
        assertThat(f.service.renewLease(ticket.linkId(), LEASE, 60)).isFalse();
        assertThat(f.service.isPeerActive(peer(OWNER, HOST_INSTALL), "host", Long.toString(HOST), HOST_KEY)).isTrue();
    }

    @Test
    void disconnectUpdatesDirectoryAndReconnectRestoresPresence() {
        Fixture fixture = fixture("remote_disconnect_presence");
        var authorizer = new RemoteControlGatewayAuthorizer(fixture.service);
        authorizer.onPeerClosed("host", Long.toString(HOST), true);
        assertThat(fixture.service.get(admin(OWNER), HOST).online()).isTrue();
        assertThatThrownBy(() -> fixture.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request()))
            .isInstanceOfSatisfying(RemoteControlException.class,
                error -> assertThat(error.code()).isEqualTo("ENT_REMOTE_UNAVAILABLE"));

        authorizer.onPeerClosed("host", Long.toString(HOST), false);
        var disconnected = fixture.service.get(admin(OWNER), HOST);
        assertThat(disconnected.online()).isFalse();
        assertThat(disconnected.remoteEnabled()).isTrue();
        assertThatThrownBy(() -> fixture.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request()))
            .isInstanceOfSatisfying(RemoteControlException.class,
                error -> assertThat(error.code()).isEqualTo("ENT_REMOTE_UNAVAILABLE"));
        fixture.service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[\"remote.connect\"]", 0);
        assertThat(fixture.service.get(admin(OWNER), HOST).online()).isTrue();
    }

    @Test
    void repeatedPresenceRefreshesTimestampWithoutChangingCapabilityRevision() {
        Fixture fixture = fixture("remote_capability_revision");
        var oldHeartbeat = Instant.now().minusSeconds(10);
        fixture.store.updatePresence(TENANT, HOST, "READY", true, List.of("remote.connect"), List.of("relay"), oldHeartbeat);
        var previous = fixture.service.get(admin(OWNER), HOST);

        fixture.service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[\"remote.connect\"]", 0);
        var refreshed = fixture.service.get(admin(OWNER), HOST);
        assertThat(refreshed.lastPresenceAt()).isAfter(previous.lastPresenceAt());
        assertThat(refreshed.capabilityRevision()).isEqualTo(previous.capabilityRevision());

        fixture.service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[]", 0);
        assertThat(fixture.service.get(admin(OWNER), HOST).capabilityRevision()).isEqualTo(previous.capabilityRevision() + 1);
    }

    @Test
    void retryAfterTicketExpiryRequiresNewIdempotencyKey() throws InterruptedException {
        Fixture fixture = fixture("remote_expired_ticket_retry");
        UUID key = UUID.randomUUID();
        var ticket = fixture.service.createEmployeeTicket(employee(), HOST, key, request());
        long waitMillis = Duration.between(Instant.now(), ticket.expiresAt()).toMillis();
        Thread.sleep(Math.max(0, waitMillis) + 100);
        assertThatThrownBy(() -> fixture.service.createEmployeeTicket(employee(), HOST, key, request()))
            .isInstanceOfSatisfying(RemoteControlException.class,
                error -> assertThat(error.code()).isEqualTo("ENT_REMOTE_TICKET_EXPIRED"));
        assertThat(fixture.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request()).linkId())
            .isNotEqualTo(ticket.linkId());
    }

    @Test
    void hostReceivesOnlyPlatformIceServersAndTicketBoundCredentials() {
        var fixture = fixture("remote_trusted_ice");
        var properties = new RemoteNettyProperties();
        var service = new RemoteControlService(fixture.store, new RemoteRedisStateStore(REDIS), JSON, properties,
            new RemoteAuditTrail(fixture.database.jdbc(), AUDIT_IDS::incrementAndGet));
        for (boolean turn : new boolean[]{false, true}) {
            String url = turn ? "turn:turn.example.test:3478" : "stun:stun.example.test:3478";
            properties.setIceServerUrls(List.of(url));
            properties.setTurnSharedSecret("test-turn-secret");
            var ticket = service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request());
            var gateway = new RemoteGateway(JSON, new RemoteControlGatewayAuthorizer(service));
            EmbeddedChannel host = remotePeer(gateway, peer(OWNER, HOST_INSTALL), "host", Long.toString(HOST), HOST_KEY);
            EmbeddedChannel controller = remotePeer(gateway, peer(OWNER, SOURCE_INSTALL), "controller", CONTROLLER, CONTROLLER_KEY);
            try {
                send(controller, "connect.request", "\"linkId\":\"" + ticket.linkId() + "\",\"deviceId\":\"" + HOST
                    + "\",\"controllerId\":\"" + CONTROLLER + "\",\"ticket\":\"" + ticket.ticket()
                    + "\",\"iceServers\":[{\"urls\":[\"turn:untrusted.example.test\"],\"credential\":\"untrusted\"}]" + handshake(96));
                var ice = read(host).at("/payload/iceServers");
                assertThat(ice).isEqualTo(JSON.readTree(JSON.writeValueAsString(ticket)).path("iceServers"));
                assertThat(ice.at("/0/urls/0").asText()).isEqualTo(url);
                if (turn) {
                    assertThat(ice.at("/0/username").asText()).isEqualTo(
                        ticket.expiresAt().plusSeconds(properties.getTurnCredentialTtlSeconds()).getEpochSecond() + ":" + ticket.linkId());
                    assertThat(ice.at("/0/credential").asText()).isNotBlank().isNotEqualTo(properties.getTurnSharedSecret());
                } else {
                    assertThat(ice.get(0).propertyNames()).containsExactly("urls");
                }
            } finally {
                controller.finishAndReleaseAll();
                host.finishAndReleaseAll();
            }
            service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[\"remote.connect\"]", 0);
        }
    }

    @Test
    void relayOnlySuppressesIceOnNewAndRetriedTicketsAndAtTheHost() {
        var fixture = fixture("remote_relay_only");
        var properties = new RemoteNettyProperties();
        assertThat(properties.isRelayOnly()).isFalse();
        properties.setIceServerUrls(List.of("stun:stun.example.test", "turn:turn.example.test"));
        properties.setTurnSharedSecret("test-turn-secret");
        var service = new RemoteControlService(fixture.store, new RemoteRedisStateStore(REDIS), JSON, properties,
            new RemoteAuditTrail(fixture.database.jdbc(), AUDIT_IDS::incrementAndGet));
        var idempotencyKey = UUID.randomUUID();
        var ticket = service.createEmployeeTicket(employee(), HOST, idempotencyKey, request());
        assertThat(ticket.iceServers()).isNotEmpty();
        properties.setRelayOnly(true);
        properties.setTurnSharedSecret("");
        var replay = service.createEmployeeTicket(employee(), HOST, idempotencyKey, request());
        assertThat(replay.linkId()).isEqualTo(ticket.linkId());
        assertThat(replay.ticket()).isEqualTo(ticket.ticket());
        assertThat(replay.iceServers()).isEmpty();
        assertThat(service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request()).iceServers()).isEmpty();
        var authorizer = new RemoteControlGatewayAuthorizer(service);
        assertThat(authorizer.relayOnly()).isTrue();
        var gateway = new RemoteGateway(JSON, authorizer);
        EmbeddedChannel host = remotePeer(gateway, peer(OWNER, HOST_INSTALL), "host", Long.toString(HOST), HOST_KEY);
        EmbeddedChannel controller = remotePeer(gateway, peer(OWNER, SOURCE_INSTALL), "controller", CONTROLLER, CONTROLLER_KEY);
        try {
            send(controller, "connect.request", "\"linkId\":\"" + ticket.linkId() + "\",\"deviceId\":\"" + HOST
                + "\",\"controllerId\":\"" + CONTROLLER + "\",\"ticket\":\"" + ticket.ticket()
                + "\",\"iceServers\":[{\"urls\":[\"stun:untrusted.example.test\"]}]" + handshake(96));
            assertThat(read(host).at("/payload/iceServers")).isEqualTo(JSON.createArrayNode());
        } finally {
            controller.finishAndReleaseAll();
            host.finishAndReleaseAll();
        }
    }

    @Test
    void gatewayAuditsLeaseEstablishmentAndTakeover() {
        Fixture fixture = fixture("remote_link_audit");
        var ticket = fixture.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request());
        var gateway = new RemoteGateway(JSON, new RemoteControlGatewayAuthorizer(fixture.service));
        EmbeddedChannel host = remotePeer(gateway, peer(OWNER, HOST_INSTALL), "host", Long.toString(HOST), HOST_KEY);
        EmbeddedChannel controller = remotePeer(gateway, peer(OWNER, SOURCE_INSTALL), "controller", CONTROLLER, CONTROLLER_KEY);
        try {
            String link = "\"linkId\":\"" + ticket.linkId() + "\"";
            send(controller, "connect.request", link + ",\"deviceId\":\"" + HOST + "\",\"controllerId\":\"" + CONTROLLER
                + "\",\"ticket\":\"" + ticket.ticket() + "\",\"iceServers\":[]" + handshake(96));
            assertThat(read(host).path("type").asText()).isEqualTo("connect.request");
            send(host, "connect.accept", link + ",\"expiresAt\":0" + handshake(48));
            read(controller);
            send(controller, "connection.lease.acquire", link + ",\"leaseId\":\"" + LEASE + "\"");
            read(host);
            read(controller);

            gateway.disconnect(Long.toString(HOST), ticket.linkId());
            assertThat(fixture.database.jdbc().queryForList(
                "select action from ent_remote_audit_event where link_id = ? order by id", String.class, ticket.linkId()))
                .containsExactly("TICKET_ISSUED", "LINK_ESTABLISHED", "LINK_TAKEN_OVER");
        } finally {
            controller.finishAndReleaseAll();
            host.finishAndReleaseAll();
        }
    }

    @Test
    void detachedRelayKeepsOnlyItsOriginalGrantUntilRotation() {
        var f = fixture("relay_expiry");
        var ticket = f.service.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request());
        String id = ticket.linkId();
        var grant = f.service.consumeTicket(ticket.ticket(), id, ticket.deviceId(), CONTROLLER,
            CONTROLLER_KEY, peer(OWNER, SOURCE_INSTALL)).orElseThrow();
        var access = new RemoteGatewayAuthorizer.RelayAccess(grant, peer(OWNER, HOST_INSTALL), peer(OWNER, SOURCE_INSTALL));
        assertThat(f.service.relayLifetime(access)).isZero();
        assertThat(f.service.acquireLease(id, LEASE, 60)).isPresent();
        assertThat(f.service.relayLifetime(access)).isGreaterThan(10_000);
        f.service.detachLease(id, LEASE);
        f.service.removePresence(ticket.deviceId(), false);
        long ttl = f.service.relayLifetime(access);
        assertThat(ttl).isBetween(1L, 10_000L);
        f.service.detachLease(id, LEASE);
        assertThat(f.service.relayLifetime(access)).isLessThanOrEqualTo(ttl);
        String next = UUID.randomUUID().toString();
        assertThat(f.service.rotateLease(grant, LEASE, next, 60)).isEmpty();
        f.service.updatePresence(ticket.deviceId(), HOST_KEY, "READY", true, "[\"remote.connect\"]", 0);
        assertThat(f.service.renewLease(id, LEASE, 60)).isFalse();
        assertThat(f.service.rotateLease(grant, LEASE, next, 60)).isPresent();
        f.service.detachLease(id, LEASE);
        assertThat(f.service.relayLifetime(access)).isGreaterThan(10_000);
        f.service.revokeLink(id);
        assertThat(f.service.relayLifetime(access)).isZero();
    }

    @Test
    void anotherGatewayCanIssueButCannotReplayARealTicketAndCanRevokeItsLease() throws Exception {
        var fixture = fixture("remote_cluster");
        var cert = new io.netty.handler.ssl.util.SelfSignedCertificate(RemoteClusterProperties.SERVICE_NAME);
        RemotePeerAuthenticator login = role -> java.util.Optional.of(peer(OWNER, "host".equals(role) ? HOST_INSTALL : SOURCE_INSTALL));
        var owner = new RemoteControlGatewayAuthorizer(fixture.service);
        var edgeService = service(new JdbcRemoteDeviceStore(fixture.database.jdbc(), JSON), fixture.database);
        try (var a = new RemoteMeshTest.Node(cert, REDIS, owner, login);
             var b = new RemoteMeshTest.Node(cert, REDIS, new RemoteControlGatewayAuthorizer(edgeService), login);
             var client = java.net.http.HttpClient.newHttpClient()) {
            var host = new RemoteNettyServerLifecycleTest.RelayListener(false);
            var controller = new RemoteNettyServerLifecycleTest.RelayListener(false);
            var device = Long.toString(HOST);
            var hs = host.open(client, a.uri, "host", device, HOST_KEY);
            var cs = controller.open(client, b.uri, "controller", CONTROLLER, CONTROLLER_KEY);
            try {
                hs.sendText(RemoteGatewayFixture.control("presence.update", "\"state\":\"READY\",\"remoteEnabled\":true,\"capabilities\":[\"remote.connect\"]"), true).join();
                var store = new RemoteRedisStateStore(REDIS);
                for (int i = 0; i < 150 && store.read("remote:presence:" + HOST).isEmpty(); i++) Thread.sleep(40);
                var ticket = edgeService.createEmployeeTicket(employee(), HOST, UUID.randomUUID(), request());
                String link = "\"linkId\":\"" + ticket.linkId() + "\"";
                host.expectControl(cs, "connect.request", link + ",\"deviceId\":\"" + HOST + "\",\"controllerId\":\"" + CONTROLLER
                    + "\",\"ticket\":\"" + ticket.ticket() + "\",\"iceServers\":[]" + handshake(96));
                assertThat(edgeService.consumeTicket(ticket.ticket(), ticket.linkId(), device, CONTROLLER, CONTROLLER_KEY,
                    peer(OWNER, SOURCE_INSTALL))).isEmpty();
                controller.expectControl(hs, "connect.accept", link + handshake(48));
                host.expectControl(cs, "connection.lease.acquire", link + ",\"leaseId\":\"" + LEASE + "\"");
                controller.expectType("connection.lease.acquire");
                assertThat(edgeService.isLeaseActive(ticket.linkId(), LEASE)).isTrue();
                assertThat(b.gateway.currentConnection(device)).contains(ticket.linkId());
                cs.abort();
                var lost = JSON.readTree(host.text.poll(8, java.util.concurrent.TimeUnit.SECONDS));
                assertThat(lost.path("code").asText()).isEqualTo("ENT_REMOTE_NETWORK");
                assertThat(edgeService.isLeaseActive(ticket.linkId(), LEASE)).isTrue();
                cs = controller.open(client, b.uri, "controller", CONTROLLER, CONTROLLER_KEY);
                String lease = link + ",\"leaseId\":\"" + LEASE + "\"";
                host.expectControl(cs, "connection.resume", lease + ",\"deviceId\":\"" + HOST
                    + "\",\"controllerId\":\"" + CONTROLLER + "\"");
                hs.sendText(RemoteGatewayFixture.control("connection.resume.accept", lease), true).join();
                var resumed = JSON.readTree(host.text.poll(8, java.util.concurrent.TimeUnit.SECONDS));
                assertThat(resumed.path("type").asText()).isEqualTo("connection.resumed");
                assertThat(JSON.readTree(controller.text.poll(8, java.util.concurrent.TimeUnit.SECONDS))).isEqualTo(resumed);
                assertThat(resumed.at("/payload/leaseId").asText()).isEqualTo(LEASE);
                String next = UUID.fromString(resumed.at("/payload/nextLeaseId").asText()).toString();
                assertThat(edgeService.renewLease(ticket.linkId(), LEASE, 60)).isFalse();
                edgeService.releaseLease(ticket.linkId(), LEASE);
                assertThat(edgeService.isLeaseActive(ticket.linkId(), next)).isTrue();
                host.expectControl(cs, "connection.lease.renew", lease.replace(LEASE, next));
                controller.expectType("connection.lease.renew");
                b.gateway.disconnect(device, ticket.linkId());
                assertThat(edgeService.isLeaseActive(ticket.linkId(), next)).isFalse();
                assertThat(edgeService.isLeaseActive(ticket.linkId(), LEASE)).isFalse();
                assertThat(fixture.database.jdbc().queryForList(
                    "select action from ent_remote_audit_event where link_id = ? order by id", String.class, ticket.linkId()))
                    .containsExactly("TICKET_ISSUED", "LINK_ESTABLISHED", "LINK_TAKEN_OVER");
            } finally { hs.abort(); cs.abort(); }
        } finally { cert.delete(); }
    }

    private static EmbeddedChannel remotePeer(RemoteGateway gateway, RemotePeerIdentity identity, String role, String peerId, String key) {
        var channel = new EmbeddedChannel(new RemoteWebSocketHandler(JSON, RemoteProtocol.MAX_FRAME_BYTES, gateway));
        channel.attr(RemoteUpgradeAuthHandler.PEER_IDENTITY).set(identity);
        channel.attr(RemoteUpgradeAuthHandler.SESSION_ACTIVE).set(() -> true);
        send(channel, "hello", hello(role, peerId).replace(RemoteGatewayFixture.KEY, key));
        assertThat(read(channel).path("type").asText()).isEqualTo("hello.ack");
        return channel;
    }

    private static Fixture fixture(String label) {
        var db = PostgresTestDatabase.create(label);
        PostgresTestDatabase.migrate(db, null);
        PostgresTestDatabase.insertActiveUser(db, OWNER, 1_761_000_000_000_000_103L, "remote-a", "Remote A");
        PostgresTestDatabase.insertActiveUser(db, OTHER, 1_761_000_000_000_000_103L, "remote-b", "Remote B");
        insert(db, TENANT, OWNER, HOST, HOST_INSTALL);
        insert(db, TENANT, OWNER, SOURCE, SOURCE_INSTALL);
        insert(db, TENANT, OTHER, FOREIGN, UUID.randomUUID());
        insert(db, "tenant-b", OWNER, OTHER_TENANT, UUID.randomUUID());
        insert(db, TENANT, OWNER, UNPINNED, UUID.randomUUID());
        JdbcRemoteDeviceStore store = new JdbcRemoteDeviceStore(db.jdbc(), JSON);
        RemoteControlService service = service(store, db);
        assertThat(service.authorizePeer(peer(OWNER, HOST_INSTALL), "host", Long.toString(HOST), HOST_KEY)).isTrue();
        service.updatePresence(Long.toString(HOST), HOST_KEY, "READY", true, "[\"remote.connect\"]", 0);
        return new Fixture(db, store, service);
    }

    private static RemoteControlService service(JdbcRemoteDeviceStore store, PostgresTestDatabase.Database db) {
        return new RemoteControlService(store, new RemoteRedisStateStore(REDIS), JSON, new RemoteNettyProperties(),
            new RemoteAuditTrail(db.jdbc(), AUDIT_IDS::incrementAndGet));
    }

    private static void insert(PostgresTestDatabase.Database db, String tenant, long owner, long device, UUID installation) {
        db.jdbc().update("""
            insert into ent_device(id, tenant_id, user_id, installation_id, name, platform, harness_version, bundle_version,
                status, last_seen_at, revoked_at, revision)
            values (?, ?, ?, ?, 'Test Host', 'linux-amd64', '0.2.1-rc.5', '0.1.0', 'ACTIVE', ?, null, 0)
            """, device, tenant, owner, installation, Timestamp.from(Instant.now()));
        db.jdbc().update("""
            insert into ent_remote_device_config(device_id, tenant_id, remote_enabled, presence_state, capability_snapshot, last_presence_at)
            values (?, ?, true, 'READY', '{"capabilities":["remote.connect"],"transports":["relay"]}'::jsonb, ?)
            """, device, tenant, Timestamp.from(Instant.now()));
    }

    private static DeviceCallContext employee() {
        return new DeviceCallContext(TENANT, new PlatformSession(OWNER, PlatformClient.DSH_DESKTOP, "harness", SOURCE_INSTALL.toString()), "req_remote_01", "127.0.0.1", new byte[32]);
    }
    private static EnterpriseRequestContext admin(long actor) { return new EnterpriseRequestContext(TENANT, actor, "req_remote_01", "127.0.0.1", new byte[32]); }
    private static PlatformSession console(long actor, String sessionId) { return new PlatformSession(actor, PlatformClient.ENTERPRISE_ADMIN, "console", sessionId); }
    private static RemotePeerIdentity peer(long actor, UUID installation) { return new RemotePeerIdentity(TENANT, actor, "harness", installation.toString()); }
    private static RemoteTicketRequest request() { return new RemoteTicketRequest(CONTROLLER, CONTROLLER_KEY, List.of("remote.connect"), "plugin/0.1.0"); }
    private static String key(byte value) {
        byte[] bytes = new byte[32]; Arrays.fill(bytes, value);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }
    private record Fixture(PostgresTestDatabase.Database database, JdbcRemoteDeviceStore store, RemoteControlService service) {}
}
