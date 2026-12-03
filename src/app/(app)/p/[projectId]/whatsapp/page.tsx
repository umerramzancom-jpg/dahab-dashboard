import { loadProject } from '@/lib/load';
import { loadWaCampaigns, loadWaConnection } from '@/lib/whatsapp/load';
import { CampaignsClient } from './client';

export const metadata = { title: 'WhatsApp campaigns' };
export default async function WhatsappPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { userId } = await loadProject(projectId);
  const [c, conn] = await Promise.all([loadWaCampaigns(projectId), loadWaConnection(projectId)]);
  return <CampaignsClient userId={userId} projectId={projectId} campaigns={c.campaigns} connected={conn.conn?.status === 'connected'} needsAttention={conn.conn?.status === 'needs_attention'} needsMigration={c.needsMigration || conn.needsMigration} error={c.error} />;
}
