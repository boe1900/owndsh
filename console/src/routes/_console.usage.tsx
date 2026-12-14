import { createFileRoute } from '@tanstack/react-router';
import { PersonalUsagePage } from '@/features/usage/personal-usage-page';

export const Route = createFileRoute('/_console/usage')({
  component: PersonalUsageRoute
});

function PersonalUsageRoute() {
  const { bootstrap } = Route.useRouteContext();
  return <PersonalUsagePage key={bootstrap.member.id} memberId={bootstrap.member.id} />;
}
