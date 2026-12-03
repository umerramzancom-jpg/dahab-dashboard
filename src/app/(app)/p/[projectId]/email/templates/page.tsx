import { loadProject } from '@/lib/load';
import { loadConnection, loadTemplates } from '@/lib/email/load';
import { TemplatesClient } from './client';

export const metadata = { title: 'Email templates' };
export default async function TemplatesPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { userId, project } = await loadProject(projectId);
  const [t, c] = await Promise.all([loadTemplates(projectId), loadConnection(projectId)]);
  return <TemplatesClient userId={userId} projectId={projectId} storeName={project.name} postal={c.conn?.postal_address ?? null} connected={c.conn?.status === 'connected'} templates={t.templates} needsMigration={t.needsMigration || c.needsMigration} error={t.error} />;
}
