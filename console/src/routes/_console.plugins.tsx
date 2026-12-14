import { createFileRoute } from '@tanstack/react-router';
import { PluginsWorkspacePage } from '@/features/plugins/plugins-workspace-page';

export const Route = createFileRoute('/_console/plugins')({
  component: PluginsWorkspacePage
});
