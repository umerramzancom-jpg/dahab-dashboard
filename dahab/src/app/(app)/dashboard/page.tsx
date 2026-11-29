import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { loadOrders } from '@/lib/load-orders';
import { DashboardClient } from './client';
export default async function Dashboard() {
  const core = await loadCore();
  const [{ orders, error }, cd] = await Promise.all([loadOrders(), loadCampaignData()]);
  return <DashboardClient currency={core.currency} campaigns={cd.campaigns} adSets={cd.adSets} ads={cd.ads} metrics={cd.metrics} orders={orders} error={core.error ?? error ?? cd.error} />;
}
