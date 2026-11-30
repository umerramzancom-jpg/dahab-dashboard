import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { loadOrders } from '@/lib/load-orders';
import { OrdersClient } from './client';
export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const core = await loadCore(projectId);
  const [{ orders, error }, cd] = await Promise.all([loadOrders(projectId), loadCampaignData(projectId)]);
  return <OrdersClient currency={core.currency} products={core.products} campaigns={cd.campaigns.map((c) => ({ id: c.id, name: c.name }))} orders={orders} error={core.error ?? error ?? cd.error} />;
}
