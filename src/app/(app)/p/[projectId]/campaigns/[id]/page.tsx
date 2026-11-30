import { notFound } from 'next/navigation';
import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { loadOrders } from '@/lib/load-orders';
import { UUID_RE } from '@/lib/project';
import { ResultsClient } from './results-client';
export default async function Page({ params }: { params: Promise<{ projectId: string; id: string }> }) {
  const { projectId, id } = await params;
  if (!UUID_RE.test(id)) notFound();
  const core = await loadCore(projectId);
  const [d, o] = await Promise.all([loadCampaignData(projectId, { campaignId: id }), loadOrders(projectId)]);
  const campaign = d.campaigns[0];
  if (!campaign) notFound();
  const product = core.products.find((p) => p.id === campaign.product_id) ?? null;
  return <ResultsClient currency={core.currency} campaign={campaign} product={product} adSets={d.adSets} ads={d.ads} metrics={d.metrics}
    orders={o.orders.filter((x) => x.campaign_id === id)} error={core.error ?? o.error ?? d.error} />;
}
