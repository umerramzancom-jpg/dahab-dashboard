import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { PlannerClient } from './planner-client';
export default async function Page({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ campaign?: string }> }) {
  const [{ projectId }, { campaign }] = await Promise.all([params, searchParams]);
  const core = await loadCore(projectId);
  const d = await loadCampaignData(projectId);
  return <PlannerClient userId={core.userId} currency={core.currency} campaigns={d.campaigns} adSets={d.adSets} ads={d.ads} initialCampaignId={campaign ?? ''} error={core.error ?? d.error} />;
}
