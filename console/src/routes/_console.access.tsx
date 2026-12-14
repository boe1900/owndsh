import { createFileRoute } from '@tanstack/react-router';
import { AccessPolicyPage } from '@/features/access/access-policy-page';

export const Route = createFileRoute('/_console/access')({
  component: AccessPolicyPage
});
