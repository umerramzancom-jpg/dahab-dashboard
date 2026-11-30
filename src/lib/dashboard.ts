import { eachDate } from './dates.ts';
import { profit, type Order, type Profit, type ProfitOptions } from './orders.ts';
import { totalAgg, type MetricRow } from './rollup.ts';

interface Ctx { campaigns: { id: string; name: string }[]; adSets: { id: string; campaign_id: string }[]; ads: { id: string; ad_set_id: string }[] }
export interface DayPoint { date: string; revenue: number; spend: number; orders: number; sales: number; roas: number | null; attributedRoas: number | null; profit: number }
export interface CampaignPoint { id: string; name: string; spend: number; revenue: number; sales: number; roas: number | null; attributedRoas: number | null; profit: number }
const div = (a: number, b: number) => (b === 0 ? null : a / b);

/** Everything the dashboard shows, from raw rows. Orders are bucketed by order_date, ad rows by metric_date. */
export function buildDashboard(orders: Order[], metrics: MetricRow[], ctx: Ctx, from: string, to: string, opt: ProfitOptions) {
  const inO = orders.filter((o) => o.order_date >= from && o.order_date <= to);
  const inM = metrics.filter((m) => m.metric_date >= from && m.metric_date <= to);
  const allIds = ctx.campaigns.map((c) => c.id);
  const att = totalAgg(inM, allIds, ctx.adSets, ctx.ads);
  const total: Profit = profit(inO, opt, att.spend);

  const ordersByDay = new Map<string, Order[]>(), rowsByDay = new Map<string, MetricRow[]>();
  for (const o of inO) ordersByDay.set(o.order_date, [...(ordersByDay.get(o.order_date) ?? []), o]);
  for (const m of inM) rowsByDay.set(m.metric_date, [...(rowsByDay.get(m.metric_date) ?? []), m]);
  const daily: DayPoint[] = eachDate(from, to).map((date) => {
    const os = ordersByDay.get(date) ?? [];
    const a = totalAgg(rowsByDay.get(date) ?? [], allIds, ctx.adSets, ctx.ads);
    const p = profit(os, opt, a.spend);
    return { date, revenue: p.revenueBase, spend: a.spend, orders: os.length, sales: p.sales, roas: div(p.revenueBase, a.spend), attributedRoas: div(a.value, a.spend), profit: p.netProfit };
  });
  const byCampaign: CampaignPoint[] = ctx.campaigns.map((c) => {
    const a = totalAgg(inM, [c.id], ctx.adSets, ctx.ads);
    const p = profit(inO.filter((o) => o.campaign_id === c.id), opt, a.spend);
    return { id: c.id, name: c.name, spend: a.spend, revenue: p.revenueBase, sales: p.sales, roas: div(p.revenueBase, a.spend), attributedRoas: div(a.value, a.spend), profit: p.netProfit };
  });
  return { total, att, daily, byCampaign, orderCount: inO.length };
}
