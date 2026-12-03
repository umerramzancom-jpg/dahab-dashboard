// Per-customer numbers. Every money figure comes from the SAME profit engine as the dashboard (orders.ts `profit`), so a customer's revenue and
// profit always agree with the rest of Andaza. Nothing here is estimated: "lifetime value" is the OBSERVED net revenue so far, not a forecast.
import { addDays, daysBetween } from '../dates.ts';
import { isSale, profit, type Order, type ProfitOptions } from '../orders.ts';

export const LIFECYCLE = ['prospect', 'first_time', 'returning', 'at_risk', 'lost'] as const;
export type Lifecycle = (typeof LIFECYCLE)[number];
export const LIFECYCLE_LABEL: Record<Lifecycle, string> = { prospect: 'No purchase yet', first_time: 'First-time buyer', returning: 'Returning', at_risk: 'At risk', lost: 'Lost' };
/** A repeat buyer who has been quiet for this many days is "at risk"; for this many, "lost". Shown in the UI so the owner knows the rule. */
export const AT_RISK_DAYS = 90, LOST_DAYS = 180;

export interface CustomerMetrics {
  totalOrders: number; successfulOrders: number; cancelledOrders: number; refundedOrders: number; returnedOrders: number;
  grossRevenue: number; refunds: number; netRevenue: number; aov: number | null; lifetimeValue: number; profit: number; profitMarginPct: number | null;
  firstOrderDate: string | null; lastOrderDate: string | null; daysSinceLastOrder: number | null; lifecycle: Lifecycle;
  products: { key: string; name: string; productId: string | null; quantity: number; revenue: number }[];
}

export function groupByCustomer(orders: Order[]): Map<string, Order[]> {
  const m = new Map<string, Order[]>();
  for (const o of orders) if (o.customer_id) { const l = m.get(o.customer_id); if (l) l.push(o); else m.set(o.customer_id, [o]); }
  return m;
}

export function lifecycleOf(successful: number, daysSinceLast: number | null): Lifecycle {
  if (successful === 0 || daysSinceLast === null) return 'prospect';
  if (successful === 1) return 'first_time';
  if (daysSinceLast > LOST_DAYS) return 'lost';
  if (daysSinceLast > AT_RISK_DAYS) return 'at_risk';
  return 'returning';
}

/** `today` is a YYYY-MM-DD date in the project's time zone. */
export function customerMetrics(orders: Order[], opt: ProfitOptions, today: string): CustomerMetrics {
  const sales = orders.filter(isSale);
  const p = profit(orders, opt, 0);                                  // revenue and profit exactly as the dashboard defines them
  const dates = sales.map((o) => o.order_date).sort();
  const all = orders.map((o) => o.order_date).sort();
  const last = dates.length ? dates[dates.length - 1] : null;
  const since = last ? Math.max(0, daysBetween(last, today) - 1) : null;
  const byProduct = new Map<string, CustomerMetrics['products'][number]>();
  for (const o of sales) for (const i of o.items) {
    const key = i.product_id ?? `n:${i.product_name}`;
    const x = byProduct.get(key) ?? { key, name: i.product_name, productId: i.product_id, quantity: 0, revenue: 0 };
    x.quantity += i.quantity; x.revenue += i.quantity * i.unit_price; byProduct.set(key, x);
  }
  return {
    totalOrders: orders.length, successfulOrders: sales.length, cancelledOrders: orders.filter((o) => o.status === 'cancelled').length,
    refundedOrders: orders.filter((o) => o.payment_status === 'refunded' || o.payment_status === 'partially_refunded' || o.refund_amount > 0).length,
    returnedOrders: orders.filter((o) => o.status === 'returned' || o.status === 'rto').length,
    grossRevenue: p.gross + (opt.countShipping ? p.shippingRevenue : 0) - p.discounts, refunds: p.refunds, netRevenue: p.revenueBase,
    aov: sales.length ? p.revenueBase / sales.length : null, lifetimeValue: p.revenueBase, profit: p.contribution, profitMarginPct: p.revenueBase > 0 ? (p.contribution / p.revenueBase) * 100 : null,
    firstOrderDate: dates[0] ?? all[0] ?? null, lastOrderDate: last ?? (all.length ? all[all.length - 1] : null), daysSinceLastOrder: since, lifecycle: lifecycleOf(sales.length, since),
    products: [...byProduct.values()].sort((a, b) => b.revenue - a.revenue),
  };
}
export { addDays };
