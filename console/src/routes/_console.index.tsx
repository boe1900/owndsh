import { createFileRoute } from '@tanstack/react-router';
import { ModelsIndexPage } from './-models-index-page';

export const Route = createFileRoute('/_console/')({
  component: ModelsIndexPage
});
