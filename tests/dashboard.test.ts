import assert from 'node:assert/strict';
import { presetRange, eachDate, addDays, daysBetween, localISO, monthRanges, isValidTimeZone } from '../src/lib/dates.ts';
import { buildDashboard } from '../src/lib/dashboard.ts';
import type { Order } from '../src/lib/orders.ts';
import type { MetricRow } from '../src/lib/rollup.ts';

const now = new Date(2026, 10, 27, 15, 30); // Fri 27 Nov 2026, local
assert.deepEqual(presetRange('today', now), { from: '2026-11-27', to: '2026-11-27' });
assert.deepEqual(presetRange('yesterday', now), { from: '2026-11-26', to: '2026-11-26' });
assert.deepEqual(presetRange('last7', now), { from: '2026-11-21', to: '2026-11-27' });
assert.deepEqual(presetRange('last30', now), { from: '2026-10-29', to: '2026-11-27' });
assert.deepEqual(presetRange('thisMonth', now), { from: '2026-11-01', to: '2026-11-27' });
assert.deepEqual(presetRange('lastMonth', now), { from: '2026-10-01', to: '2026-10-31' });
assert.deepEqual(presetRange('lastMonth', new Date(2026, 0, 15)), { from: '2025-12-01', to: '2025-12-31' });
assert.deepEqual(presetRange('yesterday', new Date(2026, 2, 1)), { from: '2026-02-28', to: '2026-02-28' });
// 2 AM local on 28 Nov must be the 28th everywhere (in UTC+5 the UTC date is still the 27th: the old bug). Also run with TZ=Asia/Karachi.
const early = new Date(2026, 10, 28, 2, 0);
assert.equal(localISO(early), '2026-11-28');
assert.deepEqual(presetRange('today', early), { from: '2026-11-28', to: '2026-11-28' });
assert.deepEqual(presetRange('thisMonth', early), { from: '2026-11-01', to: '2026-11-28' });
assert.equal(localISO(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
// ---- project time zones: the same instant is a different calendar day in different zones
const instant = new Date('2026-11-27T20:00:00Z');            // 01:00 on the 28th in Karachi, 12:00 on the 27th in Los Angeles
assert.equal(localISO(instant, 'Asia/Karachi'), '2026-11-28');
assert.equal(localISO(instant, 'America/Los_Angeles'), '2026-11-27');
assert.equal(localISO(instant, 'UTC'), '2026-11-27');
assert.equal(localISO(new Date('2026-12-31T23:30:00Z'), 'Pacific/Kiritimati'), '2027-01-01'); // UTC+14
assert.deepEqual(presetRange('today', instant, 'Asia/Karachi'), { from: '2026-11-28', to: '2026-11-28' });
assert.deepEqual(presetRange('today', instant, 'America/Los_Angeles'), { from: '2026-11-27', to: '2026-11-27' });
assert.deepEqual(presetRange('thisMonth', new Date('2026-11-30T20:00:00Z'), 'Asia/Karachi'), { from: '2026-12-01', to: '2026-12-01' }); // month rolls over in Karachi first
assert.deepEqual(presetRange('lastMonth', new Date('2026-11-30T20:00:00Z'), 'Asia/Karachi'), { from: '2026-11-01', to: '2026-11-30' });
assert.equal(localISO(new Date('2026-03-08T09:30:00Z'), 'America/New_York'), '2026-03-08');   // across a DST change
assert.ok(isValidTimeZone('Asia/Karachi') && !isValidTimeZone('Mars/Phobos'));
assert.deepEqual(monthRanges('2026-11-27', 3), [{ label: '2026-11', from: '2026-11-01', to: '2026-11-27' }, { label: '2026-10', from: '2026-10-01', to: '2026-10-31' }, { label: '2026-09', from: '2026-09-01', to: '2026-09-30' }]);
assert.deepEqual(monthRanges('2026-01-05', 2).map((m) => [m.from, m.to]), [['2026-01-01', '2026-01-05'], ['2025-12-01', '2025-12-31']]);
assert.equal(monthRanges('2024-03-10', 2)[1].to, '2024-02-29');                                // leap year
assert.equal(daysBetween('2026-11-21', '2026-11-27'), 7);
assert.equal(addDays('2026-12-31', 1), '2027-01-01');
assert.deepEqual(eachDate('2026-11-01', '2026-11-03'), ['2026-11-01', '2026-11-02', '2026-11-03']);
assert.deepEqual(eachDate('2026-11-03', '2026-11-01'), []); assert.deepEqual(eachDate('', ''), []);
assert.equal(eachDate('2020-01-01', '2026-11-01').length, 400);

const it = (q: number, price: number, cost: number) => [{ product_id: null, product_name: 'x', quantity: q, unit_price: price, unit_cost: cost }];
const mk = (o: Partial<Order>): Order => ({ id: Math.random().toString(), order_ref: 'r', order_date: '2026-11-02', customer_ref: null, campaign_id: null, discount: 0, shipping_charged: 0, status: 'delivered', payment_status: 'collected', refund_amount: 0, items: it(1, 1000, 400), costs: { delivery: 100 }, ...o });
const mr = (o: Partial<MetricRow>): MetricRow => ({ id: Math.random().toString(), metric_date: '2026-11-02', campaign_id: 'C1', ad_set_id: null, ad_id: null, product_id: null, spend: 0, impressions: 0, reach: 0, link_clicks: 0, landing_page_views: 0, add_to_carts: 0, initiate_checkouts: 0, purchases: 0, attributed_value: 0, refunds: 0, cancelled_orders: 0, rto_orders: 0, ...o });
const orders = [
  mk({ campaign_id: 'C1' }), mk({ order_date: '2026-11-03', campaign_id: 'C1' }), mk({ order_date: '2026-11-03', status: 'rto', payment_status: 'unpaid', costs: { delivery: 100, rto: 80 } }),
  mk({ order_date: '2026-10-01' }),                // outside range
];
const metrics = [mr({ spend: 150, purchases: 2, attributed_value: 2000 }), mr({ metric_date: '2026-11-03', spend: 150, purchases: 1, attributed_value: 1000 }), mr({ metric_date: '2026-09-01', spend: 999 })];
const ctx = { campaigns: [{ id: 'C1', name: 'One' }, { id: 'C2', name: 'Two' }], adSets: [], ads: [] };
const d = buildDashboard(orders, metrics, ctx, '2026-11-01', '2026-11-05', { countShipping: true, writeOffReturnedCost: false });

assert.equal(d.orderCount, 3); assert.equal(d.total.sales, 2); assert.equal(d.att.spend, 300);
assert.equal(d.total.revenueBase, 2000);
// contribution = 2000 - 800 product - (100+100+100 delivery) - 80 rto = 820; net = 520
assert.equal(d.total.contribution, 820); assert.equal(d.total.netProfit, 520);
// daily series covers every day and sums back to totals (nothing lost or double counted)
assert.equal(d.daily.length, 5);
assert.equal(d.daily.reduce((s, x) => s + x.revenue, 0), d.total.revenueBase);
assert.equal(d.daily.reduce((s, x) => s + x.spend, 0), d.total.adSpend);
assert.equal(d.daily.reduce((s, x) => s + x.profit, 0), d.total.netProfit);
assert.equal(d.daily.reduce((s, x) => s + x.orders, 0), 3);
assert.equal(d.daily[0].roas, null); assert.equal(d.daily[1].roas, 1000 / 150); assert.equal(d.daily[2].spend, 150);
// campaign rows: C1 tagged orders only; C2 empty without NaN
const c1 = d.byCampaign.find((c) => c.id === 'C1')!, c2 = d.byCampaign.find((c) => c.id === 'C2')!;
assert.equal(c1.spend, 300); assert.equal(c1.revenue, 2000); assert.equal(c1.roas, 2000 / 300);
assert.equal(c2.spend, 0); assert.equal(c2.roas, null); assert.equal(c2.profit, 0);
// empty range data
const e = buildDashboard([], [], ctx, '2026-11-01', '2026-11-02', { countShipping: true, writeOffReturnedCost: false });
assert.equal(e.total.netMarginPct, null); assert.equal(e.daily.length, 2);
console.log('all dashboard tests passed');
