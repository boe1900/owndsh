import { createFileRoute } from '@tanstack/react-router';
import { AccountProfilePage } from '@/features/account-page';

export const Route = createFileRoute('/_console/account/')({
  component: AccountProfilePage
});
