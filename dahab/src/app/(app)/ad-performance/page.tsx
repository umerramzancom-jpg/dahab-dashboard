import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { PerformanceClient } from './client';
export default async function Page() {
  const core = await loadCore();
  const d = await loadCampaignData();
  return <PerformanceClient userId={core.userId} currency={core.currency} products={core.products} {...d} error={core.error ?? d.error} />;
}
