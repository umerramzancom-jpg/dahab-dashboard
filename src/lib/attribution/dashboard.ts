import { isSale, profit, type Order, type ProfitOptions } from '../orders.ts';

export interface DashTouchLike { order_id: string; level: 'attributed' | 'influenced'; channel: 'email' | 'whatsapp' }
/** Message revenue for the dashboard's date range. Each order has one attribution row, so the channels never overlap. Only successful sales count. */
export function messageRevenue(orders: Order[], touches: DashTouchLike[], range: { from: string; to: string }, opt: ProfitOptions) {
  const by = new Map(orders.filter((o) => o.order_date >= range.from && o.order_date <= range.to && isSale(o)).map((o) => [o.id, o]));
  const out = { email: { orders: 0, revenue: 0 }, whatsapp: { orders: 0, revenue: 0 }, influenced: { orders: 0, revenue: 0 } }, seen = new Set<string>();
  for (const t of touches) {
    const o = by.get(t.order_id); if (!o || seen.has(t.order_id)) continue; seen.add(t.order_id);
    const rev = profit([o], opt, 0).revenueBase, bucket = t.level === 'influenced' ? out.influenced : out[t.channel];
    bucket.orders++; bucket.revenue += rev;
  }
  return out;
}
