import { loadProject } from '@/lib/load';
import { loadWorkflows } from '@/lib/automation/load';
import { AutomationsClient } from './client';

export const metadata = { title: 'Automations' };
export default async function AutomationsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  await loadProject(projectId);
  const r = await loadWorkflows(projectId);
  return <AutomationsClient projectId={projectId} workflows={r.workflows} needsMigration={r.needsMigration} error={r.error} />;
}
