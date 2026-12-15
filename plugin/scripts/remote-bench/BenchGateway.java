package com.owndsh.enterprise.remote;

import com.owndsh.enterprise.auth.application.PlatformSession;
import com.owndsh.enterprise.auth.domain.PlatformClient;
import com.owndsh.enterprise.device.application.DeviceCallContext;
import com.owndsh.enterprise.remote.application.RemoteControlService;
import com.owndsh.enterprise.remote.application.RemoteTicketRequest;
import com.owndsh.enterprise.remote.persistence.JdbcRemoteDeviceStore;
import com.owndsh.enterprise.remote.persistence.RemoteAuditTrail;
import com.owndsh.enterprise.test.PostgresTestDatabase;
import com.owndsh.enterprise.test.RedisTestServer;
import com.zaxxer.hikari.HikariDataSource;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.time.Instant;
import java.sql.Timestamp;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

/** Local test containers only. Two disposable installations, no production login. */
final class BenchGateway {
    private static final long ACTOR = 2_001_100_000_000_000_003L;
    private static final String TENANT = "tenant-a";
    private static final long HOST = 9_001_001L;
    private static final UUID HOST_INSTALL = UUID.randomUUID();
    private static final UUID CLIENT_INSTALL = UUID.randomUUID();

    private static void insert(JdbcTemplate jdbc, long device, UUID installation) {
        jdbc.update("""
            insert into ent_device(id, tenant_id, user_id, installation_id, name, platform, harness_version, bundle_version,
                status, last_seen_at, revoked_at, revision)
            values (?, ?, ?, ?, 'Test Host', 'linux-amd64', '0.3.0-rc.1', '0.1.0', 'ACTIVE', ?, null, 0)
            """, device, TENANT, ACTOR, installation, Timestamp.from(Instant.now()));
        jdbc.update("""
            insert into ent_remote_device_config(device_id, tenant_id, remote_enabled, presence_state, capability_snapshot, last_presence_at)
            values (?, ?, true, 'READY', '{"capabilities":["remote.connect"],"transports":["relay"]}'::jsonb, ?)
            """, device, TENANT, Timestamp.from(Instant.now()));
    }

    public static void main(String[] args) throws Exception {
        var raw = PostgresTestDatabase.create("relay_bench");
        var redis = RedisTestServer.client();
        try (var pool = new HikariDataSource(); var input = new BufferedReader(new InputStreamReader(System.in))) {
            pool.setDataSource(raw.dataSource());
            pool.setMaximumPoolSize(6);
            var db = new PostgresTestDatabase.Database(raw.name(), pool, new JdbcTemplate(pool));
            PostgresTestDatabase.migrate(db, null);
            PostgresTestDatabase.insertActiveUser(db, ACTOR, 1_761_000_000_000_000_103L, "bench", "Bench");
            insert(db.jdbc(), HOST, HOST_INSTALL);
            insert(db.jdbc(), HOST + 1, CLIENT_INSTALL);
            var json = JsonMapper.builder().findAndAddModules().build();
            var props = new RemoteNettyProperties();
            props.setEnabled(true);
            props.setRelayOnly(true);
            props.setBindAddress("127.0.0.1");
            props.setPort(RemoteNettyServerLifecycleTest.freePort());
            var service = new RemoteControlService(new JdbcRemoteDeviceStore(db.jdbc(), json),
                new RemoteRedisStateStore(redis), json, props, new RemoteAuditTrail(db.jdbc(), new AtomicLong()::incrementAndGet));
            var gateway = new RemoteGateway(json, new RemoteControlGatewayAuthorizer(service));
            String host = UUID.randomUUID().toString(), client = UUID.randomUUID().toString();
            RemotePeerAuthenticator login = token -> {
                if (!host.equals(token) && !client.equals(token)) return Optional.empty();
                UUID device = host.equals(token) ? HOST_INSTALL : CLIENT_INSTALL;
                return Optional.of(new RemotePeerIdentity(TENANT, ACTOR, "harness", device.toString()));
            };
            var listener = new RemoteNettyServerLifecycle(props, json, login, gateway, Set.of(), "bench");
            var ctx = new DeviceCallContext(TENANT, new PlatformSession(ACTOR, PlatformClient.DSH_DESKTOP,
                "harness", CLIENT_INSTALL.toString()), "req_remote_01", "127.0.0.1", new byte[32]);
            listener.start();
            try {
                System.out.println("READY " + props.getPort() + " " + host + " " + client);
                for (String line; (line = input.readLine()) != null;) {
                    String[] command = line.split(" ");
                    if (!"TICKET".equals(command[0])) break;
                    var request = new RemoteTicketRequest(command[1], command[2], List.of("remote.connect"), "plugin/0.1.0");
                    var ticket = service.createEmployeeTicket(ctx, HOST, UUID.randomUUID(), request);
                    System.out.println("ISSUED " + ticket.linkId() + " " + ticket.ticket());
                }
            } finally { listener.stop(); }
        } finally { redis.shutdown(); }
    }
}
