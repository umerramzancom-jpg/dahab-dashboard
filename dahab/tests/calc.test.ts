import assert from 'node:assert/strict';
import * as c from '../src/lib/calc.ts';

const eq = (a: number | null, b: number | null) =>
  assert.ok(a !== null && b !== null ? Math.abs(a - b) < 1e-9 : a === b, `${a} != ${b}`);

// Spec example: price 1000, costs 600 => contribution 400, breakeven 2.5, winning 5
let u = c.unitEconomics(1000, [{ key: 'sourcing', basis: 'fixed', value: 600 }]);
eq(u.contribution, 400); eq(u.breakevenRoas, 2.5); eq(u.maxCpa, 400); eq(u.marginPct, 40);
eq(c.winningRoas(u.breakevenRoas, 2), 5);

// Percent bases + discount: 10% of list (100) + 5% of net 900 (45)
u = c.unitEconomics(1000, [
  { key: 'gateway_fee', basis: 'pct_selling_price', value: 10 },
  { key: 'cod_fee', basis: 'pct_order_revenue', value: 5 },
], 100);
eq(u.totalCosts, 145); eq(u.contribution, 755);

// Zero / negative contribution: not viable, no ROAS shown
for (const cost of [1000, 1200]) {
  u = c.unitEconomics(1000, [{ key: 'sourcing', basis: 'fixed', value: cost }]);
  assert.equal(u.viable, false); assert.equal(u.breakevenRoas, null);
}

// Same cost entered twice is rejected
assert.throws(() => c.unitEconomics(1000, [
  { key: 'rto', basis: 'fixed', value: 1 }, { key: 'rto', basis: 'fixed', value: 1 },
]));

// Blended uses totals; empty data yields nulls, not NaN/Infinity
let b = c.blended(10000, 4000, 10, 3000);
eq(b.aov, 1000); eq(b.breakevenRoas, 2.5); eq(b.roas, 10000 / 3000); eq(b.netProfit, 1000); eq(b.netMarginPct, 10);
b = c.blended(0, 0, 0, 0);
eq(b.aov, null); eq(b.roas, null); eq(b.breakevenRoas, null); eq(b.netMarginPct, null);

// Ad KPIs: every divisor zero => null
const z = c.adKpis({ spend: 0, impressions: 0, reach: 0, clicks: 0, lpv: 0, purchases: 0, value: 0 });
Object.values(z).forEach(v => assert.equal(v, null));
const k = c.adKpis({ spend: 1000, impressions: 50000, reach: 25000, clicks: 500, lpv: 400, purchases: 8, value: 6000 });
eq(k.roas, 6); eq(k.cpa, 125); eq(k.ctr, 1); eq(k.cpc, 2); eq(k.cpm, 20); eq(k.convRate, 2); eq(k.frequency, 2); eq(k.aov, 750);

// Winner logic
const rules = { multiplier: 2, minPurchases: 10, minSpend: 1000, minDays: 3 };
const m = (spend: number, purchases: number, value: number) =>
  ({ spend, impressions: 1, reach: 1, clicks: 1, lpv: 1, purchases, value });
assert.equal(c.classifyAd(m(500, 2, 3000), 2.5, 2, rules), 'potential_winner');        // 6x ROAS, thin data
assert.equal(c.classifyAd(m(2000, 12, 12000), 2.5, 4, rules), 'confirmed_winner');
assert.equal(c.classifyAd(m(2000, 12, 12000), 2.5, 4, rules, -50), 'potential_winner'); // real profit veto
assert.equal(c.classifyAd(m(2000, 12, 3000), 2.5, 4, rules), 'below_breakeven');
assert.equal(c.classifyAd(m(100, 0, 0), 2.5, 1, rules), 'needs_more_data');
assert.equal(c.classifyAd(m(2000, 12, 12000), null, 4, rules), 'no_viable_breakeven');

// Budget
eq(c.heuristicAdSetBudget(1200), 200);
assert.deepEqual(c.budgetPlan(200, 5, 7), { daily: 1000, total: 7000 });
eq(c.budgetVsCpa(1000, 400).expectedPurchasesAtMaxCpa, 2.5);
eq(c.budgetVsCpa(1000, 0).expectedPurchasesAtMaxCpa, null);

// lineAmount + roasIndicator
eq(c.lineAmount({ key: 'x', basis: 'pct_order_revenue', value: 10 }, 1000, 900), 90);
const ri = (spend: number, purchases: number, value: number, be: number | null = 2.5) => c.roasIndicator({ spend, purchases, value }, be, 2, 10);
assert.equal(ri(0, 0, 0), 'no_data');
assert.equal(ri(100, 1, 200, null), 'not_viable');
assert.equal(ri(100, 1, 200), 'below_breakeven');
assert.equal(ri(100, 1, 300), 'above_breakeven');
assert.equal(ri(100, 3, 600), 'target_achieved');      // 6x but only 3 purchases: not "strong"
assert.equal(ri(100, 12, 600), 'strong_performer');
assert.equal(ri(100, 12, 500), 'strong_performer');    // exactly 5x = target

console.log('all calc tests passed');
