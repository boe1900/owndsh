import { createFileRoute } from '@tanstack/react-router';
import { AccountLayout } from '@/features/account-page';

export const Route = createFileRoute('/_console/account')({
  component: AccountLayout
});
