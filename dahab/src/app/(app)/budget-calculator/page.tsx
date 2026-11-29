import { loadCore } from '@/lib/load';
import { createClient } from '@/lib/supabase/server';
import { BudgetClient } from './client';
export default async function Page() {
  const core = await loadCore();
  const { data, error } = await (await createClient()).from('budget_plans')
    .select('id,name,product_id,ad_sets,ads_per_ad_set,daily_budget_per_ad_set,testing_days,used_heuristic,created_at')
    .order('created_at', { ascending: false });
  const plans = (data ?? []).map((p) => ({ ...p, daily_budget_per_ad_set: Number(p.daily_budget_per_ad_set) }));
  return <BudgetClient {...core} plans={plans} error={core.error ?? error?.message ?? null} />;
}
