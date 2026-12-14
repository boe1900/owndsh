import { createFileRoute } from '@tanstack/react-router';
import { AccountSecurityPage } from '@/features/account-page';

export const Route = createFileRoute('/_console/account/security')({
  component: AccountSecurityPage
});
