import { createFileRoute } from '@tanstack/react-router';
import { MemberManagementPage } from '@/features/members/member-management-page';

export const Route = createFileRoute('/_console/members')({
  component: MemberManagementPage
});
