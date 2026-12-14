import { createFileRoute } from '@tanstack/react-router';
import { McpManagementPage } from '@/features/plugins/mcp-management-page';

export const Route = createFileRoute('/_console/mcp')({
  component: McpManagementPage
});
