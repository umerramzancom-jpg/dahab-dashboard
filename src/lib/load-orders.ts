import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { pageAll } from '@/lib/load-campaigns';
import type { CostType, Order, OrderStatus, PaymentStatus } from '@/lib/orders';

const N = (v: unknown) => Number(v ?? 0);
export async function loadOrders(projectId: string, client?: SupabaseClient): Promise<{ orders: Order[]; error: string | null }> {
  const supabase = client ?? await createClient();
  const [o0, i, c] = await Promise.all([
    pageAll<Record<string, unknown>>((f, t) => supabase.from('orders').select('id,order_ref,order_date,customer_ref,customer_id,campaign_id,discount,shipping_charged,status,payment_status,refund_amount').eq('project_id', projectId).order('order_date', { ascending: false }).order('id').range(f, t)),
    pageAll<Record<string, unknown>>((f, t) => supabase.from('order_items').select('id,order_id,product_id,product_name,quantity,unit_price,unit_cost_snapshot').eq('project_id', projectId).order('id').range(f, t)),
    pageAll<Record<string, unknown>>((f, t) => supabase.from('order_costs').select('id,order_id,cost_type,amount').eq('project_id', projectId).order('id').range(f, t)),
  ]);
  // Before migration 0012 the orders table has no customer_id: keep working exactly as before.
  const o = o0.error && /customer_id/.test(o0.error)
    ? await pageAll<Record<string, unknown>>((f, t) => supabase.from('orders').select('id,order_ref,order_date,customer_ref,campaign_id,discount,shipping_charged,status,payment_status,refund_amount').eq('project_id', projectId).order('order_date', { ascending: false }).order('id').range(f, t))
    : o0;
  const items = new Map<string, Order['items']>(), costs = new Map<string, Order['costs']>();
  for (const x of i.rows) { const k = String(x.order_id); items.set(k, [...(items.get(k) ?? []), { product_id: (x.product_id as string) ?? null, product_name: String(x.product_name), quantity: N(x.quantity), unit_price: N(x.unit_price), unit_cost: N(x.unit_cost_snapshot) }]); }
  for (const x of c.rows) { const k = String(x.order_id); costs.set(k, { ...(costs.get(k) ?? {}), [x.cost_type as CostType]: N(x.amount) }); }
  const orders: Order[] = o.rows.map((x) => ({
    id: String(x.id), order_ref: String(x.order_ref), order_date: String(x.order_date), customer_ref: (x.customer_ref as string) ?? null, customer_id: (x.customer_id as string | null) ?? null, campaign_id: (x.campaign_id as string) ?? null,
    discount: N(x.discount), shipping_charged: N(x.shipping_charged), status: x.status as OrderStatus, payment_status: x.payment_status as PaymentStatus, refund_amount: N(x.refund_amount),
    items: items.get(String(x.id)) ?? [], costs: costs.get(String(x.id)) ?? {},
  }));
  return { orders, error: o.error ?? i.error ?? c.error };
}
