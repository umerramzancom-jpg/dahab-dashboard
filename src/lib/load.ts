import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { PROJECT_COLS, UUID_RE, type Project } from '@/lib/project';
import type { CostRow } from '@/lib/costs';
import { DEFAULT_TARGETS, defaultGlobal, GLOBAL_KEYS, type GlobalCost, type Targets } from '@/lib/global-costs';
import { settingToGlobal, type SettingRow } from '@/lib/integrations/global-costs-sync';

export interface ProductWithCosts {
  id: string; name: string; sku: string | null; category: string | null;
  selling_price: number; image_url: string | null; status: 'active' | 'inactive'; costs: CostRow[];
}
/** Signed-in user's id, or redirect to login. */
export async function requireUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  return { supabase, user };
}
/** One project of the signed-in user (RLS guarantees ownership). 404 if it does not exist or is not theirs. */
export async function loadProject(projectId: string): Promise<{ userId: string; project: Project }> {
  if (!UUID_RE.test(projectId)) notFound();
  const { supabase, user } = await requireUser();
  const { data } = await supabase.from('projects').select(PROJECT_COLS).eq('id', projectId).maybeSingle();
  if (!data) notFound();
  return { userId: user.id, project: data as Project };
}
/** Project + its products and cost lines. Everything is filtered by project_id (and by RLS). */
export async function loadCore(projectId: string) {
  const { userId, project } = await loadProject(projectId);
  const supabase = await createClient();
  const [p, c0, config] = await Promise.all([
    supabase.from('products').select('id,name,sku,category,selling_price,image_url,status').eq('project_id', projectId).order('created_at', { ascending: false }),
    supabase.from('product_costs').select('product_id,cost_key,basis,value,mode').eq('project_id', projectId),
    loadStoreConfig(projectId),
  ]);
  // Before migration 0010 the `mode` column does not exist: keep working exactly as before.
  const c = c0.error?.code === '42703' ? await supabase.from('product_costs').select('product_id,cost_key,basis,value').eq('project_id', projectId) : c0;
  const error = p.error?.message ?? c.error?.message ?? null;
  const byProduct = new Map<string, CostRow[]>();
  for (const r of c.data ?? []) {
    const list = byProduct.get(r.product_id) ?? [];
    list.push({ cost_key: r.cost_key, basis: r.basis, value: Number(r.value), mode: (r as { mode?: 'custom' | 'exclude' }).mode ?? 'custom' });
    byProduct.set(r.product_id, list);
  }
  const products: ProductWithCosts[] = (p.data ?? []).map((x) => ({
    id: x.id, name: x.name, sku: x.sku, category: x.category, selling_price: Number(x.selling_price),
    image_url: x.image_url, status: x.status, costs: byProduct.get(x.id) ?? [],
  }));
  return { userId, projectId, project, currency: project.currency, timezone: project.timezone, products, error, globals: config.globals, targets: config.targets, needsMigration: config.needsMigration };
}

export interface StoreConfig { globals: GlobalCost[]; targets: Targets; needsMigration: boolean; detail?: string }
/** Global store costs + profitability targets of a project. Returns defaults (and needsMigration) if migration 0010 has not been run yet. */
export async function loadStoreConfig(projectId: string): Promise<StoreConfig> {
  const supabase = await createClient();
  const [s, t] = await Promise.all([
    supabase.from('store_cost_settings').select('cost_key,label,enabled,fixed_amount,pct,pct_basis,allocation').eq('project_id', projectId),
    supabase.from('projects').select('target_profit_per_order,target_margin_pct,budget_multiplier_low,budget_multiplier_high').eq('id', projectId).maybeSingle(),
  ]);
  if (s.error || t.error) { const e = (s.error ?? t.error)!; return { globals: GLOBAL_KEYS.map(defaultGlobal), targets: { ...DEFAULT_TARGETS }, needsMigration: true, detail: `${e.code ?? 'error'}: ${e.message}` }; }
  const saved = new Map(((s.data ?? []) as SettingRow[]).map((r) => [r.cost_key, settingToGlobal(r)]));
  const globals = [...GLOBAL_KEYS.map((k) => saved.get(k) ?? defaultGlobal(k)), ...[...saved.values()].filter((g) => !GLOBAL_KEYS.includes(g.key))];
  const d = t.data as { target_profit_per_order: number; target_margin_pct: number | null; budget_multiplier_low: number; budget_multiplier_high: number } | null;
  const targets: Targets = d ? { profitPerOrder: Number(d.target_profit_per_order), marginPct: d.target_margin_pct === null ? null : Number(d.target_margin_pct), budgetLow: Number(d.budget_multiplier_low), budgetHigh: Number(d.budget_multiplier_high) } : { ...DEFAULT_TARGETS };
  return { globals, targets, needsMigration: false };
}
