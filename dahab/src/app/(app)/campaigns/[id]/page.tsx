import { notFound } from 'next/navigation';
import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { loadOrders } from '@/lib/load-orders';
import { ResultsClient } from './results-client';
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const core = await loadCore();
  const [d, o] = await Promise.all([loadCampaignData({ campaignId: id }), loadOrders()]);
  const campaign = d.campaigns[0];
  if (!campaign) notFound();
  const product = core.products.find((p) => p.id === campaign.product_id) ?? null;
  return <ResultsClient currency={core.currency} campaign={campaign} product={product} adSets={d.adSets} ads={d.ads} metrics={d.metrics}
    orders={o.orders.filter((x) => x.campaign_id === id)} error={core.error ?? o.error ?? d.error} />;
}
