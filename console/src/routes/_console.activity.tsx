import { createFileRoute } from '@tanstack/react-router';
import { ActivityPage } from '@/features/activity/activity-page';

export const Route = createFileRoute('/_console/activity')({
  component: ActivityPage
});
