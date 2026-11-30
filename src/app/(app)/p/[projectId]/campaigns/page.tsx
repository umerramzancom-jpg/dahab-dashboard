import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { CampaignsClient } from './campaigns-client';
export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const core = await loadCore(projectId);
  const d = await loadCampaignData(projectId);
  return <CampaignsClient userId={core.userId} currency={core.currency} products={core.products} {...d} error={core.error ?? d.error} />;
}
