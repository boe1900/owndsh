import { createFileRoute } from '@tanstack/react-router';
import { SkillManagementPage } from '@/features/skills/skill-management-page';

export const Route = createFileRoute('/_console/skills')({
  component: SkillManagementPage
});
