import { loadCore } from '@/lib/load';
import { loadCampaignData } from '@/lib/load-campaigns';
import { loadOrders } from '@/lib/load-orders';
import { createClient } from '@/lib/supabase/server';
import { ProfitClient } from './client';
import { ReportsSection } from './reports-section';
export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const core = await loadCore(projectId);
  const [{ orders, error }, cd, snaps] = await Promise.all([
    loadOrders(projectId), loadCampaignData(projectId),
    (await createClient()).from('saved_reports').select('id,title,kind,created_at,snapshot').eq('project_id', projectId).order('created_at', { ascending: false }).limit(200),
  ]);
  const err = core.error ?? error ?? cd.error ?? snaps.error?.message ?? null;
  return (
    <div className="space-y-8">
      <ProfitClient userId={core.userId} currency={core.currency} campaigns={cd.campaigns} adSets={cd.adSets} ads={cd.ads} metrics={cd.metrics} orders={orders} error={err} />
      <ReportsSection currency={core.currency} campaigns={cd.campaigns} adSets={cd.adSets} ads={cd.ads} metrics={cd.metrics} orders={orders} products={core.products} snapshots={snaps.data ?? []} />
    </div>
  );
}
