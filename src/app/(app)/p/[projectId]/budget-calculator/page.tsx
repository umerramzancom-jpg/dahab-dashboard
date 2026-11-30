import { loadCore } from '@/lib/load';
import { createClient } from '@/lib/supabase/server';
import { BudgetClient } from './client';
export default async function Page({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const core = await loadCore(projectId);
  const { data, error } = await (await createClient()).from('budget_plans')
    .select('id,name,product_id,ad_sets,ads_per_ad_set,daily_budget_per_ad_set,testing_days,used_heuristic,created_at')
    .eq('project_id', projectId).order('created_at', { ascending: false });
  const plans = (data ?? []).map((p) => ({ ...p, daily_budget_per_ad_set: Number(p.daily_budget_per_ad_set) }));
  return <BudgetClient userId={core.userId} currency={core.currency} products={core.products} plans={plans} error={core.error ?? error?.message ?? null} />;
}
