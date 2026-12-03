import { loadProject } from '@/lib/load';
import { loadCampaigns, loadConnection } from '@/lib/email/load';
import { CampaignsClient } from './client';

export const metadata = { title: 'Email campaigns' };
export default async function EmailPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { userId } = await loadProject(projectId);
  const [c, conn] = await Promise.all([loadCampaigns(projectId), loadConnection(projectId)]);
  return <CampaignsClient userId={userId} projectId={projectId} campaigns={c.campaigns} connected={conn.conn?.status === 'connected'} needsAttention={conn.conn?.status === 'needs_attention'} needsMigration={c.needsMigration || conn.needsMigration} error={c.error} />;
}
