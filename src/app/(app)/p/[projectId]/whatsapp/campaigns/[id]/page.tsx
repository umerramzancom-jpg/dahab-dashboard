import { notFound } from 'next/navigation';
import { loadProject } from '@/lib/load';
import { loadWaAudienceOptions, loadWaCampaign, loadWaConnection, loadWaTemplates } from '@/lib/whatsapp/load';
import { UUID_RE } from '@/lib/project';
import { CampaignClient } from './client';

export const metadata = { title: 'WhatsApp campaign' };
export default async function WhatsappCampaignPage({ params }: { params: Promise<{ projectId: string; id: string }> }) {
  const { projectId, id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const { project } = await loadProject(projectId);
  const { campaign, stats, skipReasons } = await loadWaCampaign(projectId, id);
  if (!campaign) notFound();
  const editable = campaign.status === 'draft' || campaign.status === 'scheduled';
  const [conn, t, audiences] = await Promise.all([loadWaConnection(projectId), loadWaTemplates(projectId), editable ? loadWaAudienceOptions(projectId, project.timezone) : Promise.resolve([])]);
  return <CampaignClient projectId={projectId} storeName={project.name} campaign={campaign} stats={stats} skipReasons={skipReasons} connected={conn.conn?.status === 'connected'} templates={t.templates} audiences={audiences} />;
}
