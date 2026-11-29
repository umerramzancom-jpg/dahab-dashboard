import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import type { CostRow } from '@/lib/costs';

export interface ProductWithCosts {
  id: string; name: string; sku: string | null; category: string | null;
  selling_price: number; image_url: string | null; status: 'active' | 'inactive'; costs: CostRow[];
}
/** Loads the signed-in user's products + cost lines + currency. All reads go through RLS. */
export async function loadCore() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  const [p, c, pr] = await Promise.all([
    supabase.from('products').select('id,name,sku,category,selling_price,image_url,status').order('created_at', { ascending: false }),
    supabase.from('product_costs').select('product_id,cost_key,basis,value'),
    supabase.from('profiles').select('preferred_currency').eq('id', user.id).single(),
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
  return { userId: user.id, currency: pr.data?.preferred_currency ?? 'PKR', products, error };
}
