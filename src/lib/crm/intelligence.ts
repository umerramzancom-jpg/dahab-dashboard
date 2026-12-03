// Customer Intelligence for the dashboard. Reuses the profit engine (orders.ts `profit`) so revenue and profit agree with every other Andaza screen.
// Each figure is labelled by how it is known: OBSERVED (counted from real orders), ESTIMATED (a calculation with stated assumptions).
// Only orders linked to a customer can be analysed per customer; `coverage` says how much of the period's sales that is.
import { addDays } from '../dates.ts';
import { LIFECYCLE, lifecycleOf, type Lifecycle } from './metrics.ts';
import { isSale, profit, type Order, type ProfitOptions } from '../orders.ts';

export interface Intelligence {
  linkedOrders: number; coverage: number | null;                    // share of the period's successful sales that belong to a known customer
  totalCustomers: number;                                           // customers with at least one successful order up to the end of the period
  newCustomers: number; returningCustomers: number;                 // buying in the period for the first time / again
  repeatRate: number | null; lifetimeValue: number | null; lifetimeProfit: number | null;
  aov: number | null; customerRevenue: number; customerProfit: number; newRevenue: number; returningRevenue: number;
  cac: number | null;                                               // ESTIMATED: all ad spend in the period ÷ new customers in the period
  bySegment: { segment: Lifecycle; customers: number; revenue: number }[];
  byChannel: { channel: string; customers: number; revenue: number }[];   // first tracked visit source; 'Not tracked' when unknown
  trend: { month: string; refunds: number; cancelled: number; returned: number; orders: number }[];
}

const monthOf = (d: string) => d.slice(0, 7);
export function customerIntelligence(orders: Order[], range: { from: string; to: string }, opt: ProfitOptions, adSpend: number, channels: Record<string, string> = {}): Intelligence {
  const { from, to } = range;
  const linked = orders.filter((o) => o.customer_id && o.order_date <= to);
  const byCustomer = new Map<string, Order[]>();
  for (const o of linked) { const l = byCustomer.get(o.customer_id!); if (l) l.push(o); else byCustomer.set(o.customer_id!, [o]); }

  const inRange = (o: Order) => o.order_date >= from && o.order_date <= to;
  const periodAllSales = orders.filter((o) => inRange(o) && isSale(o)).length;
  const periodLinked = linked.filter(inRange);
  const periodLinkedSales = periodLinked.filter(isSale).length;

  const firstSale = new Map<string, string>(), saleCount = new Map<string, number>(), lastSale = new Map<string, string>();
  for (const [id, os] of byCustomer) {
    const dates = os.filter(isSale).map((o) => o.order_date).sort();
    if (dates.length) { firstSale.set(id, dates[0]); saleCount.set(id, dates.length); lastSale.set(id, dates[dates.length - 1]); }
  }
  const buyers = [...firstSale.keys()];
  const isNew = (id: string) => (firstSale.get(id) ?? '') >= from;                   // first ever successful purchase falls inside the period
  const periodBuyers = new Set(periodLinked.filter(isSale).map((o) => o.customer_id!));
  const newCustomers = [...periodBuyers].filter(isNew).length, returningCustomers = periodBuyers.size - newCustomers;

  const lifetime = buyers.map((id) => profit(byCustomer.get(id)!, opt, 0));
  const repeat = buyers.filter((id) => (saleCount.get(id) ?? 0) >= 2).length;
  const all = profit(periodLinked, opt, 0);
  const split = (cls: boolean) => profit(periodLinked.filter((o) => periodBuyers.has(o.customer_id!) && isNew(o.customer_id!) === cls), opt, 0).revenueBase;

  const seg = new Map<Lifecycle, { customers: number; revenue: number }>(LIFECYCLE.map((l) => [l, { customers: 0, revenue: 0 }]));
  for (const id of periodBuyers) {
    const days = Math.max(0, Math.round((Date.parse(to) - Date.parse(lastSale.get(id)!)) / 86400000));
    const x = seg.get(lifecycleOf(saleCount.get(id) ?? 0, days))!;
    x.customers++; x.revenue += profit(periodLinked.filter((o) => o.customer_id === id), opt, 0).revenueBase;
  }

  const ch = new Map<string, { customers: number; revenue: number }>();
  for (const id of periodBuyers) {
    const k = channels[id] || 'Not tracked', x = ch.get(k) ?? { customers: 0, revenue: 0 };
    x.customers++; x.revenue += profit(periodLinked.filter((o) => o.customer_id === id), opt, 0).revenueBase; ch.set(k, x);
  }

  // refund / cancellation trend: all orders (not only linked ones), the last six calendar months ending at the period end
  const months: string[] = [];
  for (let k = 5; k >= 0; k--) { const d = addDays(to.slice(0, 7) + '-01', 0); const [y, m] = d.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 - k, 1)); months.push(`${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`); }
  const trend = months.map((month) => {
    const os = orders.filter((o) => monthOf(o.order_date) === month);
    return { month, refunds: os.filter(isSale).reduce((s, o) => s + o.refund_amount, 0), cancelled: os.filter((o) => o.status === 'cancelled').length, returned: os.filter((o) => o.status === 'returned' || o.status === 'rto').length, orders: os.length };
  });

  return {
    linkedOrders: periodLinked.length, coverage: periodAllSales > 0 ? periodLinkedSales / periodAllSales : null, totalCustomers: buyers.length, newCustomers, returningCustomers,
    repeatRate: buyers.length ? repeat / buyers.length : null,
    lifetimeValue: buyers.length ? lifetime.reduce((s, p) => s + p.revenueBase, 0) / buyers.length : null, lifetimeProfit: buyers.length ? lifetime.reduce((s, p) => s + p.contribution, 0) / buyers.length : null,
    aov: periodLinkedSales ? all.revenueBase / periodLinkedSales : null, customerRevenue: all.revenueBase, customerProfit: all.contribution, newRevenue: split(true), returningRevenue: split(false),
    cac: adSpend > 0 && newCustomers > 0 ? adSpend / newCustomers : null,
    bySegment: LIFECYCLE.map((s) => ({ segment: s, ...seg.get(s)! })).filter((x) => x.customers > 0), trend,
    byChannel: [...ch].map(([channel, v]) => ({ channel, ...v })).sort((a, b) => b.revenue - a.revenue),
  };
}
