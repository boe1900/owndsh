-- Existing servers may contain private headers and have restricted audiences.
-- Keep the original data for administrators, never publish it to the tenant catalog.
alter table ent_mcp_server rename to ent_mcp_server_archive;
alter table ent_mcp_grant rename to ent_mcp_grant_archive;
alter table ent_mcp_catalog rename to ent_mcp_catalog_archive;
alter table ent_mcp_idempotency rename to ent_mcp_idempotency_archive;

alter table sys_role_menu disable trigger trg_ent_built_in_role_menu_immutable;
delete from sys_role_menu where menu_id = 1903100000000001003;
alter table sys_role_menu enable trigger trg_ent_built_in_role_menu_immutable;
delete from sys_menu where menu_id = 1903100000000001003;

create table ent_connector
(
    id              bigint primary key,
    tenant_id       varchar(20) not null,
    server_name     varchar(32) not null check (server_name ~ '^[a-z][a-z0-9_-]*$'),
    display_name    varchar(120) not null,
    description     varchar(1000) not null,
    url             varchar(2048) not null,
    auth_type       varchar(16) not null check (auth_type in ('none','oauth')),
    client_id       varchar(255),
    scope           varchar(2048),
    status          varchar(16) not null default 'DISABLED' check (status in ('ACTIVE','DISABLED')),
    revision        bigint not null default 0 check (revision >= 0),
    created_by      bigint not null references sys_user (user_id),
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now(),
    idempotency_key uuid not null,
    request_sha256  varchar(64) not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
    unique (tenant_id, idempotency_key),
    check (auth_type = 'oauth' or (client_id is null and scope is null))
);

-- DSH maps hyphens and underscores to the same credential reference.
create unique index ux_ent_connector_name on ent_connector (tenant_id, replace(server_name, '_', '-'));
