// Advertising Budget Planner + store-level economics. Pure functions over real data; nothing is estimated from outside the project's own rows.
import { blended, safeDiv, type CostLine } from './calc.ts';
import { desiredProfit, effectiveCosts, productEconomics, type GlobalCost, type OwnCostRow, type ProductEconomics, type Targets } from './global-costs.ts';
import { funnel, profit, type Order, type Profit, type ProfitOptions } from './orders.ts';

export interface PlannerProduct { id: string; name: string; selling_price: number; status: string; costs: OwnCostRow[] }
export interface ProductBudgetRow { id: string; name: string; price: number; costsMissing: boolean; economics: ProductEconomics; lines: CostLine[] }

/** A product with no sourcing cost has an overstated profit: flagged, never hidden. */
export function productBudgetRows(products: PlannerProduct[], globals: GlobalCost[], t: Targets): ProductBudgetRow[] {
  return products.filter((p) => p.status === 'active').map((p) => {
    const { lines } = effectiveCosts(p.selling_price, p.costs, globals);
    return { id: p.id, name: p.name, price: p.selling_price, costsMissing: !p.costs.some((c) => c.cost_key === 'sourcing' && c.mode !== 'exclude'), economics: productEconomics(p.selling_price, lines, t), lines };
  });
}

export interface OrderBudgetRow {
  scope: string; id: string | null; orders: number; sales: number; aov: number | null; avgContribution: number | null; breakevenRoas: number | null;
  breakevenCpa: number | null; targetCpa: number | null; budgetLow: number | null; budgetHigh: number | null;
  spend: number | null; actualCpa: number | null; overBreakeven: boolean; notes: string[];
}
export const MIN_SALES_FOR_PLAN = 10;

/** Budget guidance from ACTUAL successful sales. AOV and contribution are per sale; target CPA = avg contribution - desired profit. */
export function orderBudgetRow(scope: string, id: string | null, orders: Order[], t: Targets, opt: ProfitOptions, spend: number | null, spendMissingNote?: string): OrderBudgetRow {
  const p: Profit = profit(orders, opt, 0);
  const b = blended(p.revenueBase, p.contribution, p.sales, 0);
  const notes: string[] = [];
  if (p.sales === 0) notes.push('No successful sales (delivered and collected) in this period, so there is nothing to plan from yet.');
  else if (p.sales < MIN_SALES_FOR_PLAN) notes.push(`Only ${p.sales} successful sale${p.sales === 1 ? '' : 's'}: treat these figures as rough (${MIN_SALES_FOR_PLAN}+ is more reliable).`);
  if (p.sales > 0 && p.productCosts === 0) notes.push('No product costs are recorded on these orders, so profit is overstated. Enter product costs first.');
  if (spend === null && spendMissingNote) notes.push(spendMissingNote);
  const want = b.aov !== null ? desiredProfit(b.aov, t) : 0;
  const bec = b.avgContribution !== null && b.avgContribution > 0 ? b.avgContribution : null;
  const target = bec !== null && bec - want > 0 ? bec - want : null;
  if (bec !== null && target === null) notes.push('Your desired profit per order is higher than the average profit before ads.');
  if (p.sales > 0 && bec === null) notes.push('Average profit before ads is zero or negative: Not Profitable at current costs.');
  const actualCpa = spend !== null && spend > 0 && p.sales > 0 ? spend / p.sales : null;
  return {
    scope, id, orders: orders.length, sales: p.sales, aov: b.aov, avgContribution: b.avgContribution, breakevenRoas: b.breakevenRoas,
    breakevenCpa: bec, targetCpa: target, budgetLow: target === null ? null : target * t.budgetLow, budgetHigh: target === null ? null : target * t.budgetHigh,
    spend, actualCpa, overBreakeven: actualCpa !== null && bec !== null && actualCpa > bec, notes,
  };
}

/** Store-level economics for the dashboard, with the order-status breakdown. Cancelled orders never count as revenue. */
export function storeEconomics(orders: Order[], opt: ProfitOptions, adSpend: number, attributedValue: number, attributedPurchases: number) {
  const p = profit(orders, opt, adSpend);
  const b = blended(p.revenueBase, p.contribution, p.sales, adSpend);
  const f = funnel(orders);
  return {
    profit: p, funnel: f,
    refunded: orders.filter((o) => o.payment_status === 'refunded' || o.payment_status === 'partially_refunded' || o.refund_amount > 0).length,
    totalVariableCosts: p.productCosts + p.nonProductCosts, avgContribution: b.avgContribution, aov: b.aov, blendedBreakevenRoas: b.breakevenRoas,
    actualRoas: b.roas, attributedRoas: safeDiv(attributedValue, adSpend), actualCpa: safeDiv(adSpend, p.sales), attributedCpa: safeDiv(adSpend, attributedPurchases),
    profitAfterAds: p.netProfit,
  };
}

/** Lowest price at which profit before ads reaches the desired profit (plus 1 currency unit), from the product's own cost lines.
 *  At no discount, fixed costs F stay and percentage costs P scale with price: price - F - P*price >= desired  =>  price = (F + desired) / (1 - P). Null if P >= 100%. */
export function priceForTarget(lines: CostLine[], desired: number): number | null {
  const F = lines.reduce((s, l) => s + (l.basis === 'fixed' ? l.value : 0), 0);
  const P = lines.reduce((s, l) => s + (l.basis === 'fixed' ? 0 : l.value / 100), 0);
  if (P >= 1) return null;
  return (F + desired + 1) / (1 - P);
}
