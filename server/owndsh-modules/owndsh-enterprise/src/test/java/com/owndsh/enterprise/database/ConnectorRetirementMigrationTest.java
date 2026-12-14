package com.owndsh.enterprise.database;

import com.owndsh.enterprise.test.PostgresTestDatabase;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("dev")
class ConnectorRetirementMigrationTest {
    @Test
    void retiresPopulatedConnectorCatalogAndPermissionsWithoutLosingArchivesOrPluginAccess() {
        var database = PostgresTestDatabase.create("connector_upgrade");
        PostgresTestDatabase.migrate(database, "58");
        long userId = 1900800000000910001L;
        PostgresTestDatabase.insertActiveUser(database, userId, 1761000000000000103L, "owner", "Owner");
        database.jdbc().update("""
            insert into ent_mcp_server(id,tenant_id,server_name,display_name,transport,url,auth_json,reconnect_json,created_by,status)
            values (81,'000000','private','Private','streamable-http','https://private.example.test',
                    '{"type":"none"}','{}',?,'ACTIVE')
            """, userId);
        database.jdbc().update("""
            insert into ent_mcp_grant(id,tenant_id,server_id,subject_type,subject_id,created_by)
            values (82,'000000',81,'USER',?,?)
            """, userId, userId);

        PostgresTestDatabase.migrate(database, "59");
        assertThat(database.jdbc().queryForObject("select count(*) from ent_connector", Integer.class)).isZero();
        database.jdbc().update("""
            insert into ent_connector(id,tenant_id,server_name,display_name,description,url,auth_type,status,
                                      created_by,idempotency_key,request_sha256)
            values (83,'000000','wiki','Wiki','Docs','https://wiki.example.test','none','ACTIVE',
                    ?,'123e4567-e89b-42d3-a456-426614174059',repeat('a',64))
            """, userId);
        database.jdbc().update("""
            insert into sys_role(role_id,role_name,role_key,role_sort,status)
            values (84,'Custom','custom_connector_role',15,'0')
            """);
        database.jdbc().update("""
            insert into sys_role_menu(role_id,menu_id)
            values (84,1903100000000001001), (84,1903100000000001002), (84,1900400000000001009)
            """);

        var flyway = PostgresTestDatabase.migrate(database, null);
        assertConnectorsRetired(database);
        assertThat(database.jdbc().queryForObject("""
            select server_name from ent_connector_archive where id=83 and tenant_id='000000' and status='ACTIVE'
            """, String.class)).isEqualTo("wiki");
        assertThat(database.jdbc().queryForList("select menu_id from sys_role_menu where role_id=84", Long.class))
            .containsExactly(1900400000000001009L);
        assertThat(database.jdbc().queryForObject("""
            select s.server_name from ent_mcp_server_archive s
            join ent_mcp_grant_archive g on g.server_id=s.id where g.subject_id=?
            """, String.class, userId)).isEqualTo("private");
        assertThat(flyway.migrate().migrationsExecuted).isZero();
    }

    private static void assertConnectorsRetired(PostgresTestDatabase.Database database) {
        assertThat(database.jdbc().queryForObject("""
            select count(*) from information_schema.tables
            where table_schema='public' and table_name='ent_connector'
            """, Integer.class)).isZero();
        assertThat(database.jdbc().queryForObject("select count(*) from sys_menu where perms like 'ent:mcp:%'", Integer.class))
            .isZero();
        assertThat(database.jdbc().queryForObject("""
            select count(*) from sys_role_menu
            where menu_id in (1903100000000001001, 1903100000000001002, 1903100000000001003)
            """, Integer.class)).isZero();
    }
}
