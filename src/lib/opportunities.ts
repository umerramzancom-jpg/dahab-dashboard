// Rule-based opportunity analysis. Every finding quotes the project's own numbers; nothing is invented, and an
// impact figure appears ONLY when it can be computed from real data (the formula is stated). No external AI model is used here.
import { priceForTarget, type ProductBudgetRow, type OrderBudgetRow } from './planner.ts';
import type { Order } from './orders.ts';
import { isSale } from './orders.ts';
import type { Targets } from './global-costs.ts';

export type OppKind = 'high_profit' | 'low_margin' | 'not_for_standalone' | 'bundle' | 'aov' | 'price' | 'campaign_over_cpa' | 'budget_shift';
export interface Opportunity {
  id: string; kind: OppKind; title: string; facts: string[]; reasoning: string; action: string;
  impact?: { amount: number; basis: string };            // only when computable from real data
  dataLimits?: string;
}
type Money = (n: number | null) => string;
const pct = (n: number | null) => (n === null ? '—' : `${n.toFixed(1)}%`);

export interface OppInput {
  products: ProductBudgetRow[]; orders: Order[]; campaignRows: OrderBudgetRow[]; campaignProfit: { id: string; name: string; spend: number; profit: number; sales: number }[];
  targets: Targets; fmt: Money; minBundleOrders?: number;
}

export function findOpportunities(i: OppInput): Opportunity[] {
  const out: Opportunity[] = [];
  const m = i.fmt;
  const priced = i.products.filter((p) => !p.costsMissing);
  const missing = i.products.filter((p) => p.costsMissing);

  // 1. high profit
  for (const p of priced.filter((x) => x.economics.viability === 'profitable' && (x.economics.marginPct ?? 0) >= 40).sort((a, b) => b.economics.profitBeforeAds - a.economics.profitBeforeAds).slice(0, 3)) {
    const e = p.economics;
    out.push({ id: `hp-${p.id}`, kind: 'high_profit', title: `${p.name}: strong candidate for advertising`,
      facts: [`Selling price ${m(p.price)}`, `Profit before ads ${m(e.profitBeforeAds)} (${pct(e.marginPct)} margin)`, `Break-even ROAS ${e.breakevenRoas?.toFixed(2)}x, target CPA ${m(e.targetCpa)}`],
      reasoning: 'A high margin leaves room to pay for customers: you can afford a higher CPA than on thinner products.',
      action: `Test it as a standalone ad with a daily budget of ${m(e.budgetLow)} to ${m(e.budgetHigh)}.` });
  }
  // 2. low margin / 3. not for standalone
  for (const p of priced) {
    const e = p.economics;
    if (e.viability === 'not_profitable') out.push({ id: `np-${p.id}`, kind: 'not_for_standalone', title: `${p.name}: not profitable at current costs`,
      facts: [`Selling price ${m(p.price)}`, `Total variable cost ${m(e.totalVariableCost)}`, `Profit before ads ${m(e.profitBeforeAds)}`],
      reasoning: 'Every order loses money before any ad spend, so no ROAS can make it profitable.', action: 'Do not advertise it on its own. Raise the price, cut a cost, or sell it only inside a bundle.' });
    else if (e.viability === 'target_unreachable') out.push({ id: `tu-${p.id}`, kind: 'not_for_standalone', title: `${p.name}: cannot reach your profit target through ads`,
      facts: [`Break-even CPA ${m(e.breakevenCpa)}`, `Desired profit per order ${m(e.desiredProfit)}`, `Profit before ads ${m(e.profitBeforeAds)}`],
      reasoning: 'It breaks even but leaves less than your desired profit even at zero extra ad cost beyond break-even.', action: 'Raise the price or lower costs before spending on ads.' });
    else if ((e.marginPct ?? 100) < 15) out.push({ id: `lm-${p.id}`, kind: 'low_margin', title: `${p.name}: thin margin`,
      facts: [`Margin ${pct(e.marginPct)}`, `Break-even CPA ${m(e.breakevenCpa)}`, `Break-even ROAS ${e.breakevenRoas?.toFixed(2)}x`],
      reasoning: 'A small margin means a small CPA budget: it needs a high ROAS to be worth advertising.', action: 'Advertise only with a strong creative, or use it as part of a bundle.' });
  }
  // 4. price adjustments: price at which the profit target is met, using the product's own costs (percentage costs scale with price)
  for (const p of priced.filter((x) => x.economics.viability !== 'profitable').slice(0, 3)) {
    const need = priceForTarget(p.lines, p.economics.desiredProfit);
    if (need !== null && need > p.price) out.push({ id: `pr-${p.id}`, kind: 'price', title: `${p.name}: price adjustment to reach your target`,
      facts: [`Current price ${m(p.price)}`, `Price that reaches your profit target ${m(Math.ceil(need))} (+${m(Math.ceil(need) - p.price)})`],
      reasoning: "Calculated from this product's own costs: percentage costs rise with the price, fixed costs do not.",
      action: `Test a price near ${m(Math.ceil(need))}, or reduce its costs.`,
      impact: { amount: Math.ceil(need) - p.price, basis: 'extra revenue per order at the new price; real profit also depends on how much volume falls' } });
  }
  // 5. bundles from real co-purchases
  const minB = i.minBundleOrders ?? 3;
  const pair = new Map<string, { a: string; b: string; n: number; revenue: number }>();
  const sales = i.orders.filter(isSale);
  for (const o of sales) {
    const ids = [...new Set(o.items.map((x) => x.product_id).filter((x): x is string => !!x))].sort();
    for (let x = 0; x < ids.length; x++) for (let y = x + 1; y < ids.length; y++) {
      const k = `${ids[x]}|${ids[y]}`; const cur = pair.get(k) ?? { a: ids[x], b: ids[y], n: 0, revenue: 0 };
      cur.n++; cur.revenue += o.items.reduce((s, it) => s + it.quantity * it.unit_price, 0) - o.discount; pair.set(k, cur);
    }
  }
  const nameOf = (id: string) => i.products.find((p) => p.id === id)?.name ?? 'a product';
  for (const c of [...pair.values()].filter((x) => x.n >= minB).sort((a, b) => b.n - a.n).slice(0, 3)) {
    out.push({ id: `bd-${c.a}-${c.b}`, kind: 'bundle', title: `Bundle: ${nameOf(c.a)} + ${nameOf(c.b)}`,
      facts: [`Bought together in ${c.n} successful orders`, `Average order value of those orders ${m(c.revenue / c.n)}`],
      reasoning: 'Customers already buy these together. One bundle offer shares a single packaging and delivery cost.', action: 'Create a bundle offer and advertise it as one product.',
      dataLimits: `Based on ${c.n} real orders. A bundle's profit depends on the bundle price you choose.` });
  }
  // 6. AOV
  const nSales = sales.length;
  if (nSales >= 10) {
    const single = sales.filter((o) => o.items.reduce((s, x) => s + x.quantity, 0) === 1).length;
    const rev = sales.reduce((s, o) => s + o.items.reduce((t, x) => t + x.quantity * x.unit_price, 0) - o.discount, 0);
    const aov = rev / nSales;
    if (single / nSales >= 0.7) out.push({ id: 'aov', kind: 'aov', title: 'Most orders contain a single item',
      facts: [`${single} of ${nSales} successful orders (${pct(single / nSales * 100)}) have one item`, `Average order value ${m(aov)}`],
      reasoning: 'A higher order value spreads packaging, delivery and ad cost over more revenue.', action: 'Add a bundle, a free-shipping threshold, or a "buy 2" offer.',
      dataLimits: 'No profit impact is estimated: it depends on how many customers would respond.' });
  }
  // 7. campaigns over break-even CPA
  for (const c of i.campaignRows.filter((r) => r.overBreakeven && r.id)) {
    const over = (c.actualCpa! - c.breakevenCpa!) * c.sales;
    out.push({ id: `cpa-${c.id}`, kind: 'campaign_over_cpa', title: `${c.scope}: CPA above break-even`,
      facts: [`Actual CPA ${m(c.actualCpa)} vs break-even CPA ${m(c.breakevenCpa)}`, `${c.sales} successful sales, spend ${m(c.spend)}`],
      reasoning: 'The campaign pays more to win a customer than that customer earns before ads.', action: 'Pause or restructure it: new creatives, audiences, or a cheaper offer.',
      impact: { amount: over, basis: '(actual CPA - break-even CPA) x successful sales in this period: what the campaign lost against break-even' } });
  }
  // 8. budget reallocation: real profit per campaign
  const losing = i.campaignProfit.filter((c) => c.spend > 0 && c.profit < 0).sort((a, b) => a.profit - b.profit);
  const winning = i.campaignProfit.filter((c) => c.spend > 0 && c.profit > 0).sort((a, b) => b.profit - a.profit);
  if (losing.length && winning.length) out.push({ id: 'shift', kind: 'budget_shift', title: 'Move budget from losing to profitable campaigns',
    facts: [`Losing: ${losing.map((c) => `${c.name} (${m(c.profit)})`).join(', ')}`, `Profitable: ${winning.map((c) => `${c.name} (+${m(c.profit)})`).join(', ')}`],
    reasoning: 'Profit after ads is computed from real orders tagged to each campaign in this period.', action: `Reduce spend on ${losing[0].name} and raise it gradually on ${winning[0].name}.`,
    impact: { amount: -losing.reduce((s, c) => s + c.profit, 0), basis: 'total loss of the losing campaigns in this period: an upper bound on what stopping them would have saved' },
    dataLimits: 'Past profit does not guarantee future results. Scale a winner in small steps.' });
  if (missing.length) out.push({ id: 'costs-missing', kind: 'low_margin', title: `${missing.length} product${missing.length === 1 ? ' has' : 's have'} no sourcing cost`,
    facts: [missing.slice(0, 5).map((p) => p.name).join(', ')], reasoning: 'Without a sourcing cost profit is overstated, so these products are left out of the findings above.', action: 'Enter their product costs on Unit Economics.' });
  return out;
}

