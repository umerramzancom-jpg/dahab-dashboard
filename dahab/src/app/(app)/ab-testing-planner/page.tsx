import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { PlannerClient } from './planner-client';
export default async function Page({ searchParams }: { searchParams: Promise<{ campaign?: string }> }) {
  const { campaign } = await searchParams;
  const core = await loadCore();
  const d = await loadCampaignData();
  return <PlannerClient userId={core.userId} currency={core.currency} campaigns={d.campaigns} adSets={d.adSets} ads={d.ads} initialCampaignId={campaign ?? ''} error={core.error ?? d.error} />;
}
