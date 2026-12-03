// The ONLY data the AI advisor ever sees: a compact summary built from numbers Andaza has already calculated (the same functions the dashboard uses).
// The model explains and prioritises; it does not compute. Customer names, phone numbers, addresses, order references and credentials are never included.
import { blended } from '../calc.ts';
import { buildDashboard } from '../dashboard.ts';
import { addDays } from '../dates.ts';
import { findOpportunities } from '../opportunities.ts';
import { funnel, isSale, type Order, type ProfitOptions } from '../orders.ts';
import { MIN_SALES_FOR_PLAN, orderBudgetRow, productBudgetRows, storeEconomics, type PlannerProduct } from '../planner.ts';
import { VIABILITY_LABEL, type GlobalCost, type Targets } from '../global-costs.ts';
import { fmt } from '../money.ts';
import type { MetricRow } from '../rollup.ts';

export interface SnapshotInput {
  project: { name: string; business_name: string | null; industry: string | null; currency: string; timezone: string };
  today: string; days: 7 | 30 | 90;
  products: (PlannerProduct & { category?: string | null })[]; globals: GlobalCost[]; targets: Targets; needsMigration: boolean;
  campaigns: { id: string; name: string; product_id: string | null; status: string; source?: string }[];
  adSets: { id: string; campaign_id: string }[]; ads: { id: string; ad_set_id: string }[]; metrics: MetricRow[]; orders: Order[];
}
export const OPT: ProfitOptions = { countShipping: true, writeOffReturnedCost: false };
const r2 = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);
/** Names come from the user's store and from Meta, so they are treated as untrusted text: control characters, markup and quotes are removed and the length is capped. */
export const clean = (s: unknown, n = 80) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>`"\\{}]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const pctChange = (cur: number, prev: number) => (prev === 0 ? null : r2(((cur - prev) / Math.abs(prev)) * 100));

export function buildSnapshot(i: SnapshotInput) {
  const cur = { from: addDays(i.today, -(i.days - 1)), to: i.today };
  const prev = { from: addDays(cur.from, -i.days), to: addDays(cur.from, -1) };
  const ctx = { campaigns: i.campaigns, adSets: i.adSets, ads: i.ads };
  const m = (n: number | null) => fmt(n, i.project.currency);

  const side = (range: { from: string; to: string }) => {
    const d = buildDashboard(i.orders, i.metrics, ctx, range.from, range.to, OPT);
    const inRange = i.orders.filter((o) => o.order_date >= range.from && o.order_date <= range.to);
    const s = storeEconomics(inRange, OPT, d.att.spend, d.att.value, d.att.purchases);
    const b = blended(d.total.revenueBase, d.total.contribution, d.total.sales, d.att.spend);
    return { d, inRange, s, b };
  };
  const c = side(cur), p = side(prev);
  const summarize = (x: ReturnType<typeof side>) => ({
    ordersPlaced: x.d.orderCount, successfulSales: x.d.total.sales, collectedRevenue: r2(x.d.total.revenueBase), adSpend: r2(x.d.att.spend),
    profitBeforeAds: r2(x.d.total.contribution), netProfitAfterAds: r2(x.d.total.netProfit), netMarginPct: r2(x.d.total.netMarginPct),
    averageOrderValue: r2(x.b.aov), actualRoas: r2(x.b.roas), breakevenRoas: r2(x.b.breakevenRoas), actualCpa: r2(x.s.actualCpa),
    metaAttributedRoas: r2(x.s.attributedRoas), metaAttributedPurchases: x.d.att.purchases,
  });
  const curS = summarize(c), prevS = summarize(p);

  // products: economics from their own costs; units sold from real successful orders in the period
  const rows = productBudgetRows(i.products, i.globals, i.targets);
  const sold = new Map<string, { units: number; revenue: number }>();
  for (const o of c.inRange.filter(isSale)) for (const it of o.items) if (it.product_id) { const x = sold.get(it.product_id) ?? { units: 0, revenue: 0 }; x.units += it.quantity; x.revenue += it.quantity * it.unit_price; sold.set(it.product_id, x); }
  const products = [...rows].sort((a, b) => (sold.get(b.id)?.units ?? 0) - (sold.get(a.id)?.units ?? 0) || b.economics.profitBeforeAds - a.economics.profitBeforeAds).slice(0, 12).map((r) => ({
    name: clean(r.name), price: r2(r.price), costsMissing: r.costsMissing, verdict: VIABILITY_LABEL[r.economics.viability],
    profitBeforeAds: r2(r.economics.profitBeforeAds), marginPct: r2(r.economics.marginPct), breakevenRoas: r2(r.economics.breakevenRoas), breakevenCpa: r2(r.economics.breakevenCpa),
    targetCpa: r2(r.economics.targetCpa), suggestedDailyTestBudget: r.economics.budgetLow === null ? null : { low: r2(r.economics.budgetLow), high: r2(r.economics.budgetHigh) },
    unitsSoldInPeriod: sold.get(r.id)?.units ?? 0, revenueInPeriod: r2(sold.get(r.id)?.revenue ?? 0),
  }));

  // campaigns: spend from Meta-reported rows, revenue and profit only from orders tagged to the campaign
  const nameOfProduct = new Map(i.products.map((x) => [x.id, clean(x.name)]));
  const campInfo = new Map(i.campaigns.map((x) => [x.id, x]));
  const camps = c.d.byCampaign.filter((x) => x.spend > 0 || x.revenue > 0).sort((a, b) => b.spend - a.spend).slice(0, 12);
  const campaigns = camps.map((x) => {
    const info = campInfo.get(x.id);
    return { name: clean(x.name), status: info?.status ?? null, importedFromMeta: info?.source === 'meta', linkedProduct: info?.product_id ? nameOfProduct.get(info.product_id) ?? null : null,
      spend: r2(x.spend), taggedRevenue: r2(x.revenue), taggedSales: x.sales, actualRoas: r2(x.roas), metaAttributedRoas: r2(x.attributedRoas), profitAfterAds: r2(x.profit) };
  });

  // opportunities: the app's own rule-based findings (every figure already computed from real data)
  const campRows = [orderBudgetRow('whole store', null, c.inRange, i.targets, OPT, c.d.att.spend > 0 ? c.d.att.spend : null)]
    .concat(c.d.byCampaign.filter((x) => c.inRange.some((o) => o.campaign_id === x.id) || x.spend > 0).map((x) => orderBudgetRow(clean(x.name), x.id, c.inRange.filter((o) => o.campaign_id === x.id), i.targets, OPT, x.spend > 0 ? x.spend : null)));
  const opps = findOpportunities({ products: rows, orders: c.inRange, campaignRows: campRows.filter((r) => r.id), campaignProfit: c.d.byCampaign.map((x) => ({ id: x.id, name: clean(x.name), spend: x.spend, profit: x.profit, sales: x.sales })), targets: i.targets, fmt: m })
    .slice(0, 8).map((o) => ({ title: clean(o.title, 140), facts: o.facts.map((f) => clean(f, 160)), action: clean(o.action, 200), impact: o.impact ? { amount: r2(o.impact.amount), basis: clean(o.impact.basis, 160) } : null }));

  // honest list of what the numbers cannot tell
  const gaps: string[] = [];
  const noCost = rows.filter((r) => r.costsMissing);
  if (noCost.length) gaps.push(`${noCost.length} active product(s) have no sourcing cost, so their profit is overstated: ${noCost.slice(0, 5).map((r) => clean(r.name)).join(', ')}.`);
  if (c.d.att.spend > 0 && c.d.orderCount === 0) gaps.push('Ad spend exists in this period but there are no orders, so revenue is zero.');
  const unlinked = camps.filter((x) => x.spend > 0 && !campInfo.get(x.id)?.product_id);
  if (unlinked.length) gaps.push(`${unlinked.length} campaign(s) with spend are not linked to a product, so their spend is missing from product-level profitability: ${unlinked.slice(0, 5).map((x) => clean(x.name)).join(', ')}.`);
  const sales = c.inRange.filter(isSale);
  const untagged = sales.filter((o) => !o.campaign_id).length;
  if (sales.length && c.d.att.spend > 0 && untagged > 0) gaps.push(`${untagged} of ${sales.length} successful sales are not tagged to a campaign, so campaign-level revenue and profit are understated; store-level figures are complete.`);
  if (sales.length > 0 && sales.length < MIN_SALES_FOR_PLAN) gaps.push(`Only ${sales.length} successful sale(s) in this period: conclusions are rough.`);
  if (prevS.ordersPlaced === 0 && prevS.adSpend === 0) gaps.push('There is no data in the previous period, so no comparison is possible.');
  if (!(i.targets.profitPerOrder > 0) && !(i.targets.marginPct && i.targets.marginPct > 0)) gaps.push('No desired profit target is set, so target CPA equals break-even CPA.');
  if (i.needsMigration) gaps.push('Global store costs are not available yet (a database update is pending), so shared costs may be missing.');
  if (c.d.att.spend > 0) gaps.push('Meta-attributed figures use Meta\'s own attribution window and can change for recent days; collected revenue comes from real orders.');

  return {
    project: { name: clean(i.project.name), business: clean(i.project.business_name), industry: clean(i.project.industry), currency: i.project.currency, timezone: i.project.timezone },
    period: { ...cur, days: i.days }, previousPeriod: prev,
    store: { thisPeriod: curS, previousPeriod: prevS, change: { collectedRevenuePct: pctChange(curS.collectedRevenue ?? 0, prevS.collectedRevenue ?? 0), adSpendPct: pctChange(curS.adSpend ?? 0, prevS.adSpend ?? 0), netProfitChange: r2((curS.netProfitAfterAds ?? 0) - (prevS.netProfitAfterAds ?? 0)) } },
    orderStatusThisPeriod: funnel(c.inRange),
    targets: { desiredProfitPerOrder: r2(i.targets.profitPerOrder), desiredMarginPct: r2(i.targets.marginPct), testBudgetMultiplier: [i.targets.budgetLow, i.targets.budgetHigh] },
    products, campaigns, opportunities: opps, dataGaps: gaps,
  };
}
export type Snapshot = ReturnType<typeof buildSnapshot>;
