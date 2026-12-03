import { loadProject } from '@/lib/load';
import { loadWaConnection, loadWaTemplates } from '@/lib/whatsapp/load';
import { TemplatesClient } from './client';

export const metadata = { title: 'WhatsApp templates' };
export default async function WhatsappTemplatesPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  await loadProject(projectId);
  const [c, t] = await Promise.all([loadWaConnection(projectId), loadWaTemplates(projectId)]);
  return <TemplatesClient projectId={projectId} conn={c.conn} templates={t.templates} rules={t.rules} needsMigration={c.needsMigration || t.needsMigration} error={t.error ?? c.error} />;
}
