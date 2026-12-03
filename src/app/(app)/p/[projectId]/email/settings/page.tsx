import { loadProject } from '@/lib/load';
import { loadConnection } from '@/lib/email/load';
import { SettingsClient } from './client';

export const metadata = { title: 'Email settings' };
export default async function EmailSettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { project } = await loadProject(projectId);
  const r = await loadConnection(projectId);
  return <SettingsClient projectId={projectId} projectName={project.name} conn={r.conn} suppressed={r.suppressed} needsMigration={r.needsMigration} error={r.error} />;
}
