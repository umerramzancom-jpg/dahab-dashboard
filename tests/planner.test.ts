import assert from 'node:assert/strict';
import { productBudgetRows, orderBudgetRow, storeEconomics, priceForTarget } from '../src/lib/planner.ts';
import { findOpportunities } from '../src/lib/opportunities.ts';
import { defaultGlobal, type GlobalCost } from '../src/lib/global-costs.ts';
import type { Order } from '../src/lib/orders.ts';

const T = { profitPerOrder: 100, marginPct: null, budgetLow: 2, budgetHigh: 3 };
const OPT = { countShipping: false, writeOffReturnedCost: false };
const pack: GlobalCost = { ...defaultGlobal('packaging'), enabled: true, fixed: 100 };
const mk = (id: string, status: Order['status'], pay: Order['payment_status'], items: Order['items'], over: Partial<Order> = {}): Order => ({
  id, order_ref: id, order_date: '2026-11-01', customer_ref: null, campaign_id: null, discount: 0, shipping_charged: 0, status, payment_status: pay, refund_amount: 0, items, costs: {}, ...over });
const it = (pid: string, q: number, price: number, cost: number) => ({ product_id: pid, product_name: pid, quantity: q, unit_price: price, unit_cost: cost });

// products: price, costs, inheritance, different prices => different ROAS
const prods = [
  { id: 'a', name: 'Necklace', selling_price: 2000, status: 'active', costs: [{ cost_key: 'sourcing', basis: 'fixed' as const, value: 800 }] },
  { id: 'b', name: 'Ring', selling_price: 1000, status: 'active', costs: [{ cost_key: 'sourcing', basis: 'fixed' as const, value: 700 }] },
  { id: 'c', name: 'Loss maker', selling_price: 500, status: 'active', costs: [{ cost_key: 'sourcing', basis: 'fixed' as const, value: 500 }] },
  { id: 'd', name: 'No costs yet', selling_price: 900, status: 'active', costs: [] },
  { id: 'e', name: 'Old', selling_price: 900, status: 'inactive', costs: [] },
];
const rows = productBudgetRows(prods, [pack], T);
assert.equal(rows.length, 4);                                    // inactive excluded
const a = rows[0].economics, b = rows[1].economics;
assert.equal(a.profitBeforeAds, 1100); assert.equal(a.targetCpa, 1000); assert.equal(a.budgetLow, 2000); assert.equal(a.budgetHigh, 3000);
assert.equal(b.profitBeforeAds, 200); assert.equal(b.targetCpa, 100); assert.ok(a.breakevenRoas! !== b.breakevenRoas!);
assert.equal(rows[2].economics.viability, 'not_profitable'); assert.equal(rows[2].economics.breakevenRoas, null);
assert.equal(rows[3].costsMissing, true);

// store level with actual orders; cancelled / returned / unpaid are not revenue; multi-item order's per-order cost is on the order, once
const orders: Order[] = [
  mk('o1', 'delivered', 'collected', [it('a', 1, 2000, 800), it('b', 1, 1000, 700)], { costs: { delivery: 200, packaging: 100 } }),
  mk('o2', 'delivered', 'collected', [it('a', 1, 2000, 800)], { costs: { delivery: 200, packaging: 100, refund_provision: 50 } }),
  mk('o3', 'cancelled', 'unpaid', [it('a', 1, 2000, 800)]),
  mk('o4', 'returned', 'refunded', [it('b', 1, 1000, 700)], { costs: { return_shipping: 150, packaging: 100 } }),
  mk('o5', 'delivered', 'partially_refunded', [it('b', 1, 1000, 700)], { refund_amount: 300, costs: { packaging: 100 } }),
  mk('o6', 'pending', 'unpaid', [it('b', 1, 1000, 700)]),
];
const s = storeEconomics(orders, OPT, 1000, 5000, 2);
assert.equal(s.profit.sales, 3);                                 // o1, o2, o5
assert.equal(s.funnel.cancelled, 1); assert.equal(s.funnel.returned, 1); assert.equal(s.funnel.pending, 1); assert.equal(s.refunded, 2);
assert.equal(s.profit.gross, 3000 + 2000 + 1000); assert.equal(s.profit.refunds, 300); assert.equal(s.profit.revenueBase, 5700);
assert.equal(s.profit.packaging, 100 + 100 + 100 + 100);        // every packed order, charged once each: o1 (2 items) pays once
assert.equal(s.profit.refundProvision, 50); assert.equal(s.profit.returnShipping, 150);
const prodCost = 800 + 700 + 800 + 700;                         // only counted sales' product cost (returned order excluded)
assert.equal(s.profit.productCosts, 800 + 700 + 800 + 700);
assert.equal(s.totalVariableCosts, prodCost + 200 + 200 + 400 + 50 + 150);
assert.equal(s.profit.contribution, 5700 - s.totalVariableCosts);
assert.equal(s.aov, 5700 / 3); assert.equal(s.avgContribution, s.profit.contribution / 3);
assert.equal(s.blendedBreakevenRoas, 5700 / s.profit.contribution);     // weighted, not an average of product ROAS
assert.equal(s.actualRoas, 5.7); assert.equal(s.attributedRoas, 5); assert.equal(s.actualCpa, 1000 / 3); assert.equal(s.attributedCpa, 500);
assert.equal(s.profitAfterAds, s.profit.contribution - 1000);
// nothing divides by zero
const z = storeEconomics([], OPT, 0, 0, 0);
assert.equal(z.aov, null); assert.equal(z.blendedBreakevenRoas, null); assert.equal(z.actualCpa, null); assert.equal(z.actualRoas, null);

// campaign-level plan from real data
const camp = orderBudgetRow('Eid', 'c1', orders, T, OPT, 2000);
assert.equal(camp.sales, 3); assert.ok(camp.notes.some((n) => n.includes('Only 3')));
assert.equal(camp.targetCpa, camp.avgContribution! - 100); assert.equal(camp.budgetLow, camp.targetCpa! * 2); assert.equal(camp.actualCpa, 2000 / 3);
assert.equal(camp.overBreakeven, 2000 / 3 > camp.breakevenCpa!);
const none = orderBudgetRow('x', null, [], T, OPT, null, 'No ad spend recorded.');
assert.equal(none.budgetLow, null); assert.ok(none.notes.length >= 2);
const loss = orderBudgetRow('y', null, [mk('l1', 'delivered', 'collected', [it('c', 1, 500, 500)], { costs: { delivery: 100 } })], T, OPT, null);
assert.equal(loss.targetCpa, null); assert.ok(loss.notes.some((n) => n.includes('Not Profitable')));
assert.equal(loss.breakevenRoas, null);

// price needed
assert.equal(priceForTarget([{ key: 'sourcing', basis: 'fixed', value: 500 }, { key: 'cod_fee', basis: 'pct_order_revenue', value: 10 }], 100), (500 + 100 + 1) / 0.9);
assert.equal(priceForTarget([{ key: 'x', basis: 'pct_selling_price', value: 100 }], 10), null);

// insights are grounded in real numbers; nothing without data
const fm = (n: number | null) => (n === null ? '—' : `Rs ${Math.round(n)}`);
const many: Order[] = Array.from({ length: 12 }, (_, i) => mk(`m${i}`, 'delivered', 'collected', i < 3 ? [it('a', 1, 2000, 800), it('b', 1, 1000, 700)] : [it('a', 1, 2000, 800)]));
const opp = findOpportunities({ products: rows, orders: many, campaignRows: [{ ...camp }], campaignProfit: [{ id: 'c1', name: 'Eid', spend: 500, profit: -400, sales: 3 }, { id: 'c2', name: 'Summer', spend: 500, profit: 900, sales: 6 }], targets: T, fmt: fm });
const kinds = new Set(opp.map((o) => o.kind));
for (const k of ['high_profit', 'not_for_standalone', 'bundle', 'aov', 'campaign_over_cpa', 'budget_shift']) assert.ok(kinds.has(k as never), `missing ${k}`);
for (const o of opp) { assert.ok(o.facts.length > 0 && o.reasoning && o.action, o.id); if (o.impact) assert.ok(o.impact.basis.length > 10, o.id); }
assert.equal(opp.find((o) => o.kind === 'bundle')!.facts[0], 'Bought together in 3 successful orders');
assert.equal(opp.find((o) => o.kind === 'budget_shift')!.impact!.amount, 400);
assert.ok(opp.some((o) => o.id === 'costs-missing'));                                   // products without costs are called out, not analysed
assert.equal(findOpportunities({ products: [], orders: [], campaignRows: [], campaignProfit: [], targets: T, fmt: fm }).length, 0);   // no data = no invented findings
console.log('all planner tests passed');
