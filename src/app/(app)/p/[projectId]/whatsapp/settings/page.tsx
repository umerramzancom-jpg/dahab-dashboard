import { loadProject } from '@/lib/load';
import { loadWaConnection } from '@/lib/whatsapp/load';
import { SettingsClient } from './client';

export const metadata = { title: 'WhatsApp settings' };
export default async function WhatsappSettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  await loadProject(projectId);
  const r = await loadWaConnection(projectId);
  return <SettingsClient projectId={projectId} conn={r.conn} needsMigration={r.needsMigration} error={r.error} />;
}
