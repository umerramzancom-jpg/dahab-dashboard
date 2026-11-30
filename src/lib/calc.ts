// Pure financial logic. No I/O. Full precision internally; round only for display.
export type CostBasis = 'fixed' | 'pct_selling_price' | 'pct_order_revenue';
export interface CostLine { key: string; basis: CostBasis; value: number }

const fin = (n: number) => Number.isFinite(n);
export const safeDiv = (a: number, b: number): number | null => (b === 0 || !fin(a) || !fin(b) ? null : a / b);
export const round2 = (n: number | null) => (n === null ? null : Math.round((n + Number.EPSILON) * 100) / 100);
const pct = (a: number, b: number) => { const v = safeDiv(a, b); return v === null ? null : v * 100; };

export const lineAmount = (c: CostLine, sellingPrice: number, netRevenue: number) =>
  c.basis === 'fixed' ? c.value : c.basis === 'pct_selling_price' ? sellingPrice * c.value / 100 : netRevenue * c.value / 100;

export interface UnitEconomics {
  sellingPrice: number; netRevenue: number; totalCosts: number;
  contribution: number; marginPct: number | null; maxCpa: number;
  breakevenRoas: number | null; viable: boolean;
}
/** discount is a per-order amount. pct_selling_price uses list price; pct_order_revenue uses net revenue. */
export function unitEconomics(sellingPrice: number, costs: CostLine[], discount = 0): UnitEconomics {
  if (sellingPrice < 0 || discount < 0) throw new Error('Price and discount must be >= 0');
  const keys = new Set<string>();
  for (const c of costs) {
    if (keys.has(c.key)) throw new Error(`Duplicate cost line: ${c.key}`);
    keys.add(c.key);
  }
  const netRevenue = sellingPrice - discount;
  const totalCosts = costs.reduce((s, c) => s + lineAmount(c, sellingPrice, netRevenue), 0);
  const contribution = netRevenue - totalCosts;
  const viable = contribution > 0;
  return {
    sellingPrice, netRevenue, totalCosts, contribution,
    marginPct: pct(contribution, netRevenue),
    maxCpa: contribution,
    breakevenRoas: viable ? netRevenue / contribution : null,
    viable,
  };
}
export const winningRoas = (be: number | null, mult: number) => (be === null || mult <= 0 ? null : be * mult);

export interface Blended {
  netRevenue: number; contribution: number; orders: number; adSpend: number;
  aov: number | null; avgContribution: number | null; breakevenRoas: number | null;
  roas: number | null; netProfit: number; netMarginPct: number | null;
}
/** Uses aggregate totals, never an average of product prices. */
export function blended(netRevenue: number, contribution: number, orders: number, adSpend: number): Blended {
  return {
    netRevenue, contribution, orders, adSpend,
    aov: safeDiv(netRevenue, orders), avgContribution: safeDiv(contribution, orders),
    breakevenRoas: contribution > 0 ? netRevenue / contribution : null,
    roas: safeDiv(netRevenue, adSpend),
    netProfit: contribution - adSpend, netMarginPct: pct(contribution - adSpend, netRevenue),
  };
}

export interface AdMetrics {
  spend: number; impressions: number; reach: number; clicks: number; lpv: number; purchases: number; value: number;
}
export function adKpis(a: AdMetrics) {
  const cpm = safeDiv(a.spend, a.impressions);
  return {
    roas: safeDiv(a.value, a.spend), cpa: safeDiv(a.spend, a.purchases),
    ctr: pct(a.clicks, a.impressions), cpc: safeDiv(a.spend, a.clicks),
    cpm: cpm === null ? null : cpm * 1000, convRate: pct(a.purchases, a.lpv),
    frequency: safeDiv(a.impressions, a.reach), aov: safeDiv(a.value, a.purchases),
  };
}

export type Verdict = 'below_breakeven' | 'needs_more_data' | 'potential_winner' | 'confirmed_winner' | 'no_viable_breakeven';
export interface WinnerRules { multiplier: number; minPurchases: number; minSpend: number; minDays: number }
/** Based on Meta-attributed ROAS. Pass contributionAfterAd from real orders to veto a "winner" that loses money. */
export function classifyAd(
  m: AdMetrics, breakevenRoas: number | null, days: number, r: WinnerRules, contributionAfterAd?: number,
): Verdict {
  if (breakevenRoas === null) return 'no_viable_breakeven';
  const roas = safeDiv(m.value, m.spend);
  if (roas === null) return 'needs_more_data';
  const enoughVolume = m.purchases >= r.minPurchases && m.spend >= r.minSpend;
  if (roas < breakevenRoas) return enoughVolume ? 'below_breakeven' : 'needs_more_data';
  if (roas < breakevenRoas * r.multiplier) return 'needs_more_data';
  if (!(enoughVolume && days >= r.minDays)) return 'potential_winner';
  if (contributionAfterAd !== undefined && contributionAfterAd <= 0) return 'potential_winner';
  return 'confirmed_winner';
}

export const budgetPlan = (perAdSet: number, adSets: number, days: number) => {
  const daily = perAdSet * adSets;
  return { daily, total: daily * days };
};
/** OPTIONAL starting heuristic (price / 6). Not a Meta rule or industry standard. */
export const heuristicAdSetBudget = (price: number) => price / 6;
export const budgetVsCpa = (dailyBudget: number, maxCpa: number) =>
  ({ expectedPurchasesAtMaxCpa: maxCpa > 0 ? dailyBudget / maxCpa : null });

export type RoasIndicator = 'no_data' | 'not_viable' | 'below_breakeven' | 'above_breakeven' | 'target_achieved' | 'strong_performer';
/** Quick read on one result. 'strong_performer' = target reached AND at least minPurchases purchases.
 *  It is a testing label, never proof of a winner or of future profit. */
export function roasIndicator(
  m: { spend: number; purchases: number; value: number }, breakevenRoas: number | null, multiplier: number, minPurchases: number,
): RoasIndicator {
  const roas = safeDiv(m.value, m.spend);
  if (roas === null) return 'no_data';
  if (breakevenRoas === null) return 'not_viable';
  if (roas < breakevenRoas) return 'below_breakeven';
  if (roas < breakevenRoas * multiplier) return 'above_breakeven';
  return m.purchases >= minPurchases ? 'strong_performer' : 'target_achieved';
}
