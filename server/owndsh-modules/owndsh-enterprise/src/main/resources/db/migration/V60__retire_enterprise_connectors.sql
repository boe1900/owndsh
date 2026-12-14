-- 保留 V59 目录及此前的 MCP 归档，停止企业连接器管理。
alter table ent_connector rename to ent_connector_archive;

-- 清除所有角色对旧权限的引用，包括自定义角色。插件权限保持不变。
alter table sys_role_menu disable trigger trg_ent_built_in_role_menu_immutable;
delete from sys_role_menu
where menu_id in (1903100000000001001, 1903100000000001002, 1903100000000001003)
   or menu_id in (select menu_id from sys_menu where perms in ('ent:mcp:read', 'ent:mcp:write', 'ent:mcp:grant'));
alter table sys_role_menu enable trigger trg_ent_built_in_role_menu_immutable;

delete from sys_menu
where menu_id in (1903100000000001001, 1903100000000001002, 1903100000000001003)
   or perms in ('ent:mcp:read', 'ent:mcp:write', 'ent:mcp:grant');
