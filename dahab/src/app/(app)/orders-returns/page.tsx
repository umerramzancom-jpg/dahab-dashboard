import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { loadOrders } from '@/lib/load-orders';
import { OrdersClient } from './client';
export default async function Page() {
  const core = await loadCore();
  const [{ orders, error }, cd] = await Promise.all([loadOrders(), loadCampaignData()]);
  return <OrdersClient currency={core.currency} products={core.products} campaigns={cd.campaigns.map((c) => ({ id: c.id, name: c.name }))} orders={orders} error={core.error ?? error ?? cd.error} />;
}
