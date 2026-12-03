import assert from 'node:assert/strict';
import { defaultGlobal, effectiveCosts, productEconomics, orderGlobalCosts, appliesToOrder, withoutGlobalKeys, desiredProfit, DEFAULT_TARGETS, validateGlobal, type GlobalCost, type OverrideMap } from '../src/lib/global-costs.ts';

const g = (key: string, over: Partial<GlobalCost> = {}): GlobalCost => ({ ...defaultGlobal(key), enabled: true, ...over });
const pack = g('packaging', { fixed: 100 });
const cod = g('cod_fee', { fixed: 50, pct: 2 });
const ret = g('refund_provision', { fixed: 20, pct: 5 });
const T = { ...DEFAULT_TARGETS };
const base = [{ cost_key: 'sourcing', basis: 'fixed' as const, value: 400 }];

// 1. packaging applies to a product with no own packaging row
let e = effectiveCosts(1000, base, [pack]);
assert.equal(e.detail.find((d) => d.key === 'packaging')?.amount, 100);
assert.equal(e.detail.find((d) => d.key === 'packaging')?.source, 'global');
// 2. COD: fixed + percentage together on the order value
e = effectiveCosts(1000, base, [cod]);
assert.equal(e.detail.find((d) => d.key === 'cod_fee')?.amount, 50 + 20);
// pct on selling price vs order revenue (discount)
assert.equal(effectiveCosts(1000, base, [g('cod_fee', { pct: 10 })], 200).detail.find((d) => d.key === 'cod_fee')?.amount, 80);
assert.equal(effectiveCosts(1000, base, [g('cod_fee', { pct: 10, pctBasis: 'selling_price' })], 200).detail.find((d) => d.key === 'cod_fee')?.amount, 100);
// 3. refund provision flows into economics
e = effectiveCosts(1000, base, [ret]);
assert.equal(e.detail.find((d) => d.key === 'refund_provision')?.amount, 20 + 50);
let pe = productEconomics(1000, e.lines, T);
assert.equal(pe.totalVariableCost, 400 + 70); assert.equal(pe.profitBeforeAds, 530);
// 4. disabling removes the cost
e = effectiveCosts(1000, base, [{ ...pack, enabled: false }]);
assert.equal(e.detail.some((d) => d.key === 'packaging'), false);
assert.equal(productEconomics(1000, e.lines, T).totalVariableCost, 400);
// 5. overrides: custom replaces, exclude removes, inherit uses global
e = effectiveCosts(1000, [...base, { cost_key: 'packaging', basis: 'fixed', value: 30 }], [pack]);
assert.equal(e.detail.filter((d) => d.key === 'packaging').length, 1); assert.equal(e.detail.find((d) => d.key === 'packaging')?.amount, 30);
assert.equal(e.detail.find((d) => d.key === 'packaging')?.source, 'custom');
e = effectiveCosts(1000, [...base, { cost_key: 'packaging', basis: 'fixed', value: 0, mode: 'exclude' }], [pack]);
assert.equal(e.detail.find((d) => d.key === 'packaging')?.source, 'excluded'); assert.equal(e.lines.some((l) => l.key === 'packaging'), false);
assert.equal(e.lines.reduce((s, l) => s + (l.basis === 'fixed' ? l.value : 0), 0), 400);
// legacy product rows are untouched while the global cost is off
e = effectiveCosts(1000, [...base, { cost_key: 'packaging', basis: 'fixed', value: 30 }], []);
assert.equal(e.detail.find((d) => d.key === 'packaging')?.source, 'product');
// 6. a NEW product (no rows) inherits immediately
assert.equal(effectiveCosts(777, [], [pack, cod]).detail.length, 2);
// extra future cost needs no code change
assert.equal(effectiveCosts(1000, base, [g('extra_insurance', { label: 'Insurance', pct: 1 })]).detail.find((d) => d.key === 'extra_insurance')?.amount, 10);

// 8. different prices give different break-even ROAS
const lo = productEconomics(1000, effectiveCosts(1000, base, [pack]).lines, T), hi = productEconomics(2000, effectiveCosts(2000, base, [pack]).lines, T);
assert.ok(Math.abs(lo.breakevenRoas! - 1000 / 500) < 1e-9); assert.ok(Math.abs(hi.breakevenRoas! - 2000 / 1500) < 1e-9);
assert.notEqual(lo.breakevenRoas, hi.breakevenRoas);

// 10. target CPA and daily budget, break-even CPA kept distinct
pe = productEconomics(1000, [{ key: 'sourcing', basis: 'fixed', value: 500 }], { profitPerOrder: 100, marginPct: null, budgetLow: 2, budgetHigh: 3 });
assert.equal(pe.breakevenCpa, 500); assert.equal(pe.targetCpa, 400); assert.equal(pe.budgetLow, 800); assert.equal(pe.budgetHigh, 1200);
assert.ok(Math.abs(pe.targetRoas! - 2.5) < 1e-9); assert.equal(pe.viability, 'profitable');
assert.equal(desiredProfit(1000, { ...T, marginPct: 20, profitPerOrder: 100 }), 200);          // stricter of the two
// not profitable / target unreachable: never an invalid ROAS
pe = productEconomics(1000, [{ key: 'sourcing', basis: 'fixed', value: 1000 }], T);
assert.equal(pe.breakevenRoas, null); assert.equal(pe.targetCpa, null); assert.equal(pe.budgetLow, null); assert.equal(pe.viability, 'not_profitable');
pe = productEconomics(1000, [{ key: 'sourcing', basis: 'fixed', value: 900 }], { ...T, profitPerOrder: 150 });
assert.equal(pe.viability, 'target_unreachable'); assert.equal(pe.breakevenCpa, 100); assert.equal(pe.targetCpa, null);
assert.ok(pe.breakevenRoas !== null);

// 7. multi-item orders: per-order packaging charged once; per-item charged per unit
const order = { status: 'delivered', paymentStatus: 'collected', paymentMethod: 'cod', discount: 0, shipping: 0, refundAmount: 0,
  lines: [{ productId: 'a', quantity: 2, unitPrice: 1000 }, { productId: 'b', quantity: 1, unitPrice: 500 }] };
let oc = orderGlobalCosts(order, [pack]);
assert.deepEqual(oc, [{ type: 'packaging', amount: 100 }]);
oc = orderGlobalCosts(order, [g('packaging', { fixed: 100, allocation: 'per_item' })]);
assert.deepEqual(oc, [{ type: 'packaging', amount: 300 }]);
// COD: fixed once + 2% of (items net + shipping)
oc = orderGlobalCosts({ ...order, shipping: 250 }, [cod]);
assert.equal(oc[0].amount, 50 + (2500 + 250) * 0.02);
// discount shared pro-rata reduces the percentage base
oc = orderGlobalCosts({ ...order, discount: 500 }, [g('cod_fee', { pct: 10 })]);
assert.equal(oc[0].amount, 200);
// override map: exclude line a, custom on line b (cod fixed per unit 30)
const ov: OverrideMap = new Map([['a', new Map([['cod_fee', { mode: 'exclude' as const }]])], ['b', new Map([['cod_fee', { mode: 'custom' as const, basis: 'fixed' as const, value: 30 }]])]]);
assert.equal(orderGlobalCosts(order, [cod], ov)[0].amount, 30);
// packaging custom on a product is not added twice (it is in the unit-cost snapshot)
const ovp: OverrideMap = new Map([['a', new Map([['packaging', { mode: 'custom' as const, basis: 'fixed' as const, value: 40 }]])]]);
assert.equal(orderGlobalCosts(order, [pack], ovp)[0].amount, 100);   // line b inherits: one order-level charge
assert.equal(orderGlobalCosts({ ...order, lines: [order.lines[0]] }, [pack], ovp).length, 0);   // only custom line: no global packaging

// 11. statuses: cancelled/pending get nothing; refund provision only on counted sales and never next to a real refund
for (const s of ['pending', 'confirmed', 'cancelled']) assert.deepEqual(orderGlobalCosts({ ...order, status: s }, [pack, cod, ret]), []);
assert.deepEqual(orderGlobalCosts({ ...order, status: 'returned' }, [pack, cod, ret]).map((c) => c.type), ['packaging']);
assert.deepEqual(orderGlobalCosts({ ...order, status: 'rto' }, [pack, cod, ret]).map((c) => c.type), ['packaging']);
assert.deepEqual(orderGlobalCosts({ ...order, status: 'shipped' }, [pack, cod, ret]).map((c) => c.type), ['packaging']);
assert.deepEqual(orderGlobalCosts(order, [pack, cod, ret]).map((c) => c.type), ['packaging', 'cod_fee', 'refund_provision']);
assert.equal(appliesToOrder('refund_provision', { ...order, refundAmount: 100 }), false);
assert.equal(appliesToOrder('refund_provision', { ...order, paymentStatus: 'unpaid' }), false);
assert.equal(appliesToOrder('cod_fee', { ...order, paymentMethod: 'bacs' }), false);
// integration flat defaults step aside when the same global cost is on
assert.deepEqual(withoutGlobalKeys([{ type: 'cod_fee', amount: 60 }, { type: 'delivery', amount: 200 }], [cod]), [{ type: 'delivery', amount: 200 }]);
assert.deepEqual(withoutGlobalKeys([{ type: 'cod_fee', amount: 60 }], [{ ...cod, enabled: false }]), [{ type: 'cod_fee', amount: 60 }]);
// validation
assert.ok(validateGlobal({ ...pack, pct: 101 })); assert.ok(validateGlobal({ ...pack, fixed: -1 })); assert.equal(validateGlobal(pack), null);
assert.deepEqual(orderGlobalCosts({ ...order, lines: [] }, [pack]), []);
console.log('all global-cost tests passed');
