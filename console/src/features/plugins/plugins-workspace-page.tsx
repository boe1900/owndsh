import { useRouteContext } from '@tanstack/react-router';
import { PluginManagementPage } from './plugin-management-page';

export function PluginsWorkspacePage() {
  const { bootstrap } = useRouteContext({ from: '/_console' });
  if (!bootstrap.permissions.includes('ent:plugin:read')) return <p role="status" className="p-5 text-sm text-muted-foreground">没有插件查看权限</p>;
  return <PluginManagementPage />;
}
