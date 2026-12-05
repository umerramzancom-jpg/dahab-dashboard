import { loadProject } from '@/lib/load';
import { loadConfirmation } from '@/lib/confirmation/load';
import { ConfirmationClient } from './client';

export const metadata = { title: 'Order confirmation' };
export default async function OrderConfirmationPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const proj = await loadProject(projectId);
  const r = await loadConfirmation(projectId);
  return <ConfirmationClient projectId={projectId} projectName={proj.project.name} {...r} />;
}
