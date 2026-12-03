import { notFound } from 'next/navigation';
import { loadProject } from '@/lib/load';
import { loadAudienceOptions, loadCampaign, loadConnection, loadTemplates } from '@/lib/email/load';
import { UUID_RE } from '@/lib/project';
import { CampaignClient } from './client';

export const metadata = { title: 'Campaign' };
export default async function CampaignPage({ params }: { params: Promise<{ projectId: string; id: string }> }) {
  const { projectId, id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const { project } = await loadProject(projectId);
  const { campaign, stats, skipReasons } = await loadCampaign(projectId, id);
  if (!campaign) notFound();
  const editable = campaign.status === 'draft' || campaign.status === 'scheduled';
  const [conn, t, audiences] = await Promise.all([loadConnection(projectId), editable ? loadTemplates(projectId) : Promise.resolve({ templates: [] }), editable ? loadAudienceOptions(projectId, project.timezone) : Promise.resolve([])]);
  return <CampaignClient projectId={projectId} storeName={project.name} campaign={campaign} stats={stats} skipReasons={skipReasons} connected={conn.conn?.status === 'connected'} postal={conn.conn?.postal_address ?? null}
    templates={t.templates.filter((x) => x.kind === 'promotional')} audiences={audiences} />;
}
