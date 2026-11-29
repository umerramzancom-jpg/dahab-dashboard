import assert from 'node:assert/strict';
import { funnel, isSale, profit, orderWarnings, productUnitCost, type Order } from '../src/lib/orders.ts';

const eq = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const it = (q: number, price: number, cost: number) => [{ product_id: null, product_name: 'x', quantity: q, unit_price: price, unit_cost: cost }];
const mk = (o: Partial<Order>): Order => ({ id: Math.random().toString(), order_ref: 'r', order_date: '2026-11-01', customer_ref: null, campaign_id: null, discount: 0, shipping_charged: 0, status: 'pending', payment_status: 'unpaid', refund_amount: 0, items: it(1, 100, 0), costs: {}, ...o });

const A = mk({ status: 'delivered', payment_status: 'collected', items: it(2, 500, 200), discount: 100, shipping_charged: 150, costs: { delivery: 180 } });
const B = mk({ status: 'returned', payment_status: 'unpaid', items: it(1, 700, 250), costs: { delivery: 180, return_shipping: 150 } });
const C = mk({ status: 'cancelled' });
const D = mk({ status: 'delivered', payment_status: 'partially_refunded', refund_amount: 200, items: it(1, 700, 250), costs: { delivery: 180 } });
const E = mk({ status: 'pending' });
const all = [A, B, C, D, E];

const f = funnel(all);
assert.deepEqual(f, { placed: 5, confirmed: 3, shipped: 3, delivered: 3, collected: 2, cancelled: 1, returned: 1, rto: 0, pending: 1 });
assert.equal(isSale(B), false); assert.equal(isSale(A), true); assert.equal(isSale(D), true);

let p = profit(all, { countShipping: true, writeOffReturnedCost: false }, 100);
eq(p.gross, 1700); eq(p.discounts, 100); eq(p.refunds, 200); eq(p.netCollected, 1400); eq(p.shippingRevenue, 150);
eq(p.productCosts, 650); eq(p.delivery, 540); eq(p.returnShipping, 150);
eq(p.contribution, 210); eq(p.netProfit, 110); eq(p.netMarginPct, 110 / 1550 * 100); assert.equal(p.sales, 2);

p = profit(all, { countShipping: true, writeOffReturnedCost: true }, 0);   // returned order's goods written off
eq(p.productCosts, 900); eq(p.contribution, -40);
p = profit(all, { countShipping: false, writeOffReturnedCost: false }, 0); // shipping not counted as revenue
eq(p.contribution, 60); eq(p.revenueBase, 1400);
// refund on a returned (non-sale) order is NOT subtracted again
p = profit([mk({ status: 'returned', payment_status: 'refunded', refund_amount: 700, items: it(1, 700, 250) })], { countShipping: true, writeOffReturnedCost: false }, 0);
eq(p.refunds, 0); eq(p.netCollected, 0);
// empty input: no NaN
p = profit([], { countShipping: true, writeOffReturnedCost: false }, 0); assert.equal(p.netMarginPct, null); eq(p.contribution, 0);

assert.ok(orderWarnings(mk({ status: 'delivered', payment_status: 'unpaid' })).length === 1);
assert.ok(orderWarnings(mk({ status: 'delivered', payment_status: 'collected', refund_amount: 999 })).some((w) => w.includes('Refund is larger')));
assert.equal(orderWarnings(A).length, 0);
eq(productUnitCost([{ cost_key: 'sourcing', basis: 'fixed', value: 250 }, { cost_key: 'packaging', basis: 'pct_selling_price', value: 2 }, { cost_key: 'delivery', basis: 'fixed', value: 180 }], 700), 264);
console.log('all order tests passed');
