// Attaches global store costs to mapped orders before they are stored. Costs become a SNAPSHOT on the order
// (see sync_upsert_orders: written when an order is new or changes status, never rewritten on a plain re-read).
import type { SupabaseClient } from '@supabase/supabase-js';
import { GLOBAL_KEYS, orderGlobalCosts, withoutGlobalKeys, type GlobalCost, type Override, type OverrideMap } from '../global-costs.ts';
import type { MappedOrder } from './woo-map.ts';

export interface SettingRow { cost_key: string; label: string | null; enabled: boolean; fixed_amount: number | string; pct: number | string; pct_basis: 'order_revenue' | 'selling_price'; allocation: 'per_order' | 'per_item' }
export const settingToGlobal = (r: SettingRow): GlobalCost => ({
  key: r.cost_key, label: r.label ?? r.cost_key, enabled: !!r.enabled, fixed: Number(r.fixed_amount), pct: Number(r.pct), pctBasis: r.pct_basis, allocation: r.allocation,
});

export async function loadGlobals(admin: SupabaseClient, projectId: string): Promise<GlobalCost[]> {
  const { data, error } = await admin.from('store_cost_settings').select('cost_key,label,enabled,fixed_amount,pct,pct_basis,allocation').eq('project_id', projectId);
  if (error) throw new Error(`Could not read store cost settings: ${error.message}`);
  return ((data ?? []) as SettingRow[]).map(settingToGlobal);
}

export async function attachGlobalCosts(admin: SupabaseClient, integrationId: string, batch: MappedOrder[], globals: GlobalCost[]): Promise<void> {
  if (!globals.some((g) => g.enabled)) return;                                   // nothing switched on: behaviour is exactly as before
  const extIds = [...new Set(batch.flatMap((o) => o.items.map((i) => i.product_external_id).filter((x): x is string => !!x)))];
  const idByExt = new Map<string, string>();
  const overrides: OverrideMap = new Map();
  if (extIds.length) {
    const { data: prods, error } = await admin.from('products').select('id,external_id').eq('integration_id', integrationId).in('external_id', extIds);
    if (error) throw new Error(`Could not read products: ${error.message}`);
    for (const p of (prods ?? []) as { id: string; external_id: string }[]) idByExt.set(p.external_id, p.id);
    const ids = [...idByExt.values()];
    if (ids.length) {
      const keys = [...new Set([...GLOBAL_KEYS, ...globals.map((g) => g.key)])];
      const { data: rows, error: e2 } = await admin.from('product_costs').select('product_id,cost_key,basis,value,mode').in('product_id', ids).in('cost_key', keys);
      if (e2) throw new Error(`Could not read product cost overrides: ${e2.message}`);
      for (const r of (rows ?? []) as { product_id: string; cost_key: string; basis: 'fixed' | 'pct_selling_price' | 'pct_order_revenue'; value: number; mode: 'custom' | 'exclude' }[]) {
        const o: Override = r.mode === 'exclude' ? { mode: 'exclude' } : { mode: 'custom', basis: r.basis, value: Number(r.value) };
        if (!overrides.has(r.product_id)) overrides.set(r.product_id, new Map());
        overrides.get(r.product_id)!.set(r.cost_key, o);
      }
    }
  }
  for (const o of batch) {
    const g = orderGlobalCosts({
      status: o.status, paymentStatus: o.payment_status, paymentMethod: o.payment_method || null, discount: o.discount, shipping: o.shipping_charged, refundAmount: o.refund_amount,
      lines: o.items.map((i) => ({ productId: i.product_external_id ? idByExt.get(i.product_external_id) ?? null : null, quantity: i.quantity, unitPrice: i.unit_price })),
    }, globals, overrides);
    o.global_costs = g;
    o.default_costs = withoutGlobalKeys(o.default_costs, globals);
  }
}
