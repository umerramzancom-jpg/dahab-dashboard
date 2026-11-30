import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { PROJECT_COLS, UUID_RE, type Project } from '@/lib/project';
import type { CostRow } from '@/lib/costs';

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
  const [p, c] = await Promise.all([
    supabase.from('products').select('id,name,sku,category,selling_price,image_url,status').eq('project_id', projectId).order('created_at', { ascending: false }),
    supabase.from('product_costs').select('product_id,cost_key,basis,value').eq('project_id', projectId),
  ]);
  const error = p.error?.message ?? c.error?.message ?? null;
  const byProduct = new Map<string, CostRow[]>();
  for (const r of c.data ?? []) {
    const list = byProduct.get(r.product_id) ?? [];
    list.push({ cost_key: r.cost_key, basis: r.basis, value: Number(r.value) });
    byProduct.set(r.product_id, list);
  }
  const products: ProductWithCosts[] = (p.data ?? []).map((x) => ({
    id: x.id, name: x.name, sku: x.sku, category: x.category, selling_price: Number(x.selling_price),
    image_url: x.image_url, status: x.status, costs: byProduct.get(x.id) ?? [],
  }));
  return { userId, projectId, project, currency: project.currency, timezone: project.timezone, products, error };
}
