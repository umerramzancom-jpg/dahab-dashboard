// CRM: identifier normalisation, WooCommerce customer extraction, and per-customer numbers (which must agree with the dashboard's profit engine).
import assert from 'node:assert/strict';
import { customerFromOrder, normalizeEmail, normalizePhone } from '../src/lib/crm/identity.ts';
import { customerMetrics, groupByCustomer, lifecycleOf } from '../src/lib/crm/metrics.ts';
import { profit, type Order } from '../src/lib/orders.ts';
import { mapOrder } from '../src/lib/integrations/woo-map.ts';

// ---- email
assert.equal(normalizeEmail('  Ayesha@Mail.COM '), 'ayesha@mail.com');
assert.equal(normalizeEmail('a+1@mail.com'), 'a+1@mail.com', 'plus-addressing is kept: it may be a different person');
for (const bad of ['', 'nope', 'a@b', 'a b@c.com', null, undefined, 12]) assert.equal(normalizeEmail(bad), null, String(bad));
// ---- phone (Pakistan is the default market)
for (const v of ['0300 1234567', '03001234567', '0300-1234567', '+92 300 1234567', '923001234567', '0092 300 1234567', '(0300) 123 4567', '3001234567']) assert.equal(normalizePhone(v), '+923001234567', v);
assert.equal(normalizePhone('+1 415 555 2671'), '+14155552671', 'foreign numbers keep their country code');
assert.equal(normalizePhone('+44 20 7946 0958'), '+442079460958');
for (const bad of ['', '0000000000', '1111111', '12', 'abc', '03001234567890123', null, '+92 300 12']) assert.equal(normalizePhone(bad), null, String(bad));

// ---- extraction from a WooCommerce order
{
  const c = customerFromOrder({ customer_id: 7, billing: { first_name: 'Ayesha', last_name: 'Khan', email: 'Ayesha@Mail.com', phone: '0300 1234567', city: 'Lahore', country: 'pk', address_1: 'House 1', evil: '<script>' }, shipping: { first_name: 'Sara', city: 'Karachi' } });
  assert.equal(c.woo_customer_id, '7'); assert.equal(c.name, 'Ayesha Khan'); assert.equal(c.email_normalized, 'ayesha@mail.com'); assert.equal(c.phone_normalized, '+923001234567');
  assert.equal(c.city, 'Lahore'); assert.equal(c.country, 'PK'); assert.ok(!('evil' in c.billing), 'only known address fields are kept'); assert.equal(c.shipping.city, 'Karachi');
  const g = customerFromOrder({ customer_id: 0, billing: { email: 'guest@x.com' } });
  assert.equal(g.woo_customer_id, '', 'a guest has no account id'); assert.equal(g.email_normalized, 'guest@x.com');
  assert.equal(customerFromOrder({}).email_normalized, '', 'missing details are empty, not errors');
  // the mapped order carries it, and the money fields are unchanged by it
  const raw = { id: 99, number: '99', status: 'completed', currency: 'PKR', date_created_gmt: '2026-11-01T10:00:00', date_paid_gmt: '2026-11-01T10:00:00', total: '1000', discount_total: '0', shipping_total: '0', payment_method: 'bacs', customer_id: 0,
    billing: { first_name: 'A', email: 'a@x.com' }, line_items: [{ id: 1, product_id: 5, quantity: 1, subtotal: '1000', total: '1000', name: 'Ring' }], fee_lines: [], refunds: [] };
  const m = mapOrder(raw, { timezone: 'Asia/Karachi', config: { status_map: {}, default_costs: {} } as never });
  assert.equal(m.order?.customer?.email_normalized, 'a@x.com');
}

// ---- metrics agree with the profit engine
const order = (id: string, date: string, status: Order['status'], pay: Order['payment_status'], price: number, cost: number, o: Partial<Order> = {}): Order => ({
  id, order_ref: id, order_date: date, customer_ref: null, customer_id: 'c1', campaign_id: null, discount: 0, shipping_charged: 0, status, payment_status: pay, refund_amount: 0,
  items: [{ product_id: 'p1', product_name: 'Ring', quantity: 1, unit_price: price, unit_cost: cost }], costs: { delivery: 100 }, ...o });
const OPT = { countShipping: true, writeOffReturnedCost: false };
{
  const orders = [
    order('1', '2026-09-01', 'delivered', 'collected', 5000, 2000, { shipping_charged: 200 }),
    order('2', '2026-10-01', 'delivered', 'partially_refunded', 3000, 1000, { refund_amount: 500, discount: 100 }),
    order('3', '2026-10-10', 'cancelled', 'unpaid', 9999, 4000, { costs: {} }),
    order('4', '2026-10-20', 'rto', 'unpaid', 4000, 1500, { costs: { delivery: 150, rto: 150 } }),
  ];
  const m = customerMetrics(orders, OPT, '2026-12-03');
  const p = profit(orders, OPT, 0);
  assert.equal(m.totalOrders, 4); assert.equal(m.successfulOrders, 2); assert.equal(m.cancelledOrders, 1); assert.equal(m.returnedOrders, 1); assert.equal(m.refundedOrders, 1);
  assert.equal(m.netRevenue, p.revenueBase, 'net revenue = the dashboard revenue base'); assert.equal(m.profit, p.contribution, 'customer profit = the dashboard contribution');
  assert.equal(m.refunds, 500); assert.equal(m.netRevenue, 5000 + 200 + 3000 - 100 - 500, 'cancelled and RTO orders never count as revenue');
  assert.equal(m.aov, m.netRevenue / 2); assert.equal(m.lifetimeValue, m.netRevenue);
  assert.equal(m.profit, 7600 - 3000 - (100 + 100 + 150 + 150), 'product cost only for sales; courier/RTO costs for every order they were entered on');
  assert.equal(m.firstOrderDate, '2026-09-01'); assert.equal(m.lastOrderDate, '2026-10-01'); assert.equal(m.daysSinceLastOrder, 63);
  assert.equal(m.lifecycle, 'returning'); assert.equal(m.products[0].quantity, 2); assert.equal(m.products[0].revenue, 8000, 'products are valued at what was sold');
  assert.equal(customerMetrics([], OPT, '2026-12-03').lifecycle, 'prospect'); assert.equal(customerMetrics([], OPT, '2026-12-03').aov, null, 'no sales = no AOV, not zero');
  const only = customerMetrics([order('9', '2026-12-01', 'pending', 'unpaid', 100, 50)], OPT, '2026-12-03');
  assert.equal(only.successfulOrders, 0); assert.equal(only.netRevenue, 0, 'an unpaid pending order is not revenue'); assert.equal(only.lifecycle, 'prospect');
}
// ---- lifecycle thresholds
assert.equal(lifecycleOf(0, null), 'prospect'); assert.equal(lifecycleOf(1, 500), 'first_time'); assert.equal(lifecycleOf(3, 30), 'returning');
assert.equal(lifecycleOf(3, 91), 'at_risk'); assert.equal(lifecycleOf(3, 90), 'returning'); assert.equal(lifecycleOf(3, 181), 'lost');
// ---- grouping ignores unlinked orders
{
  const g = groupByCustomer([order('a', '2026-01-01', 'delivered', 'collected', 1, 0), order('b', '2026-01-02', 'delivered', 'collected', 1, 0, { customer_id: null }), order('c', '2026-01-03', 'delivered', 'collected', 1, 0, { customer_id: 'c2' })]);
  assert.equal(g.size, 2); assert.equal(g.get('c1')?.length, 1);
}
// ---- segments
import { DEFAULT_SEGMENTS, customMembers, defaultMembers, factsFor, matches, validateSegment, type CustomerFacts, type SegmentDef } from '../src/lib/crm/segments.ts';
{
  const TODAY = '2026-12-03';
  const src = (id: string, extra: Partial<{ deleted_at: string | null; city: string | null; tags: string[]; email_marketing_consent: string }> = {}) => ({ id, deleted_at: null, city: 'Lahore', acquisition_source: null, email_marketing_consent: 'unknown', whatsapp_marketing_consent: 'unknown', tags: [] as string[], ...extra });
  const mk = (id: string, n: number, date: string, price: number, extra: Partial<Order> = {}) => Array.from({ length: n }, (_, k) => order(`${id}-${k}`, date, 'delivered', 'collected', price, 100, { customer_id: id, costs: {}, ...extra }));
  const people: [ReturnType<typeof src>, Order[]][] = [
    [src('big'), [...mk('big', 3, '2026-11-20', 10000)]],                                // VIP, returning, new? first order 2026-11-20 within 30d
    [src('mid', { city: 'Karachi', tags: ['wholesale'] }), mk('mid', 2, '2026-09-20', 2000)],  // returning, at risk (74 days? 2026-09-20 -> 74d: not at risk)
    [src('risk'), mk('risk', 2, '2026-07-01', 1000)],                                      // 155 days: at risk + inactive
    [src('lost'), mk('lost', 1, '2026-01-10', 500)],                                       // lost, first-time
    [src('fresh'), mk('fresh', 1, '2026-12-01', 800)],                                     // new, first-time
    [src('none'), []],                                                                      // never bought
    [src('gone', { deleted_at: '2026-01-01T00:00:00Z' }), mk('gone', 5, '2026-11-30', 99999)],  // archived: in no segment
    [src('ref'), [order('ref-0', '2026-11-10', 'delivered', 'partially_refunded', 3000, 100, { customer_id: 'ref', refund_amount: 300, costs: {} })]],
  ];
  const facts = people.map(([c, os]) => factsFor(c, os, OPT, TODAY));
  const dm = defaultMembers(facts); const ids = (k: string) => [...(dm.get(k) ?? [])].sort().join(',');
  assert.equal(ids('all'), 'big,fresh,lost,mid,none,ref,risk', 'archived customers are in no segment');
  assert.equal(ids('new'), 'big,fresh,ref'); assert.equal(ids('first_time'), 'fresh,lost,ref'); assert.equal(ids('returning'), 'big,mid,risk');
  assert.equal(ids('vip'), 'big', 'VIP: repeat buyer in the top 10% of buyers'); assert.equal(ids('high_value'), 'big,mid', 'top 20% of 6 buyers = 2 people');
  assert.equal(ids('at_risk'), 'risk'); assert.equal(ids('inactive'), 'lost,risk', 'mid last bought 74 days ago: still active'); assert.equal(ids('lost'), 'lost'); assert.equal(ids('refunds'), 'ref');
  assert.ok(DEFAULT_SEGMENTS.find((s) => s.key === 'abandoned_cart' && !s.available), 'abandoned carts are marked unavailable, never faked');
  // custom: AND / OR
  const f = Object.fromEntries(facts.map((x) => [x.id, x])) as Record<string, CustomerFacts>;
  const and: SegmentDef = { match: 'all', rules: [{ field: 'total_spend', op: 'gte', value: 4000 }, { field: 'city', op: 'is', value: 'lahore' }] };
  const or: SegmentDef = { match: 'any', rules: [{ field: 'tag', op: 'has', value: 'wholesale' }, { field: 'days_since_last_order', op: 'gt', value: 300 }] };
  assert.deepEqual([...customMembers(and, facts)].sort(), ['big'], 'AND: both rules must hold (mid spends enough but lives in Karachi)');
  assert.deepEqual([...customMembers(or, facts)].sort(), ['lost', 'mid']);
  assert.equal(matches({ match: 'all', rules: [{ field: 'purchased_product', op: 'has', value: 'ring' }] }, f.big), true);
  assert.equal(matches({ match: 'all', rules: [{ field: 'order_status', op: 'is', value: 'cancelled' }] }, f.big), false);
  assert.equal(matches({ match: 'all', rules: [{ field: 'email_consent', op: 'is', value: 'subscribed' }] }, f.big), false, 'consent defaults to not asked');
  assert.equal(matches({ match: 'all', rules: [{ field: 'last_order_date', op: 'before', value: '2026-06-01' }] }, f.lost), true);
  assert.equal(matches({ match: 'all', rules: [{ field: 'aov', op: 'gt', value: 0 }] }, f.none), false, 'no AOV never matches a number rule');
  // segments follow the data: a new order moves a customer without any stored membership
  const before = customMembers({ match: 'all', rules: [{ field: 'successful_orders', op: 'gte', value: 2 }] }, facts).has('lost');
  const after = customMembers({ match: 'all', rules: [{ field: 'successful_orders', op: 'gte', value: 2 }] }, [factsFor(src('lost'), [...mk('lost', 1, '2026-01-10', 500), ...mk('lost', 1, '2026-12-02', 500).map((o) => ({ ...o, id: 'new' }))], OPT, TODAY)]).has('lost');
  assert.equal(before, false); assert.equal(after, true);
  // validation
  assert.equal(validateSegment(and), null); assert.equal(validateSegment(or), null);
  for (const bad of [null, { match: 'x', rules: [] }, { match: 'all', rules: [] }, { match: 'all', rules: [{ field: 'nope', op: 'is', value: 'a' }] }, { match: 'all', rules: [{ field: 'total_spend', op: 'contains', value: 1 }] },
    { match: 'all', rules: [{ field: 'total_spend', op: 'gt', value: 'abc' }] }, { match: 'all', rules: [{ field: 'last_order_date', op: 'before', value: '2026-13-45' }] }, { match: 'all', rules: [{ field: 'order_status', op: 'is', value: 'bogus' }] },
    { match: 'all', rules: [{ field: 'city', op: 'is', value: '   ' }] }, { match: 'all', rules: Array.from({ length: 21 }, () => ({ field: 'city', op: 'is', value: 'x' })) }]) assert.notEqual(validateSegment(bad), null, JSON.stringify(bad)?.slice(0, 80));
}
// ---- customer intelligence (dashboard)
import { customerIntelligence } from '../src/lib/crm/intelligence.ts';
{
  const o = (id: string, cust: string | null, date: string, price: number, extra: Partial<Order> = {}) => order(id, date, 'delivered', 'collected', price, 400, { customer_id: cust, costs: { delivery: 100 }, ...extra });
  const orders = [
    o('1', 'A', '2026-08-10', 1000), o('2', 'A', '2026-11-05', 2000),                                  // A: new in August, returning in November
    o('3', 'B', '2026-11-10', 3000), o('4', 'C', '2026-11-12', 500), o('5', 'C', '2026-11-20', 500),   // B, C: new in November (C buys twice)
    o('6', null, '2026-11-15', 700),                                                                    // an order with no known customer
    order('7', '2026-11-18', 'cancelled', 'unpaid', 900, 300, { customer_id: 'B', costs: {} }),
    o('8', 'D', '2026-10-01', 1500, { refund_amount: 200 }),                                           // D: bought before the period
  ];
  const range = { from: '2026-11-01', to: '2026-11-30' };
  const r = customerIntelligence(orders, range, OPT, 3000);
  assert.equal(r.totalCustomers, 4, 'A, B, C, D have a successful order');
  assert.equal(r.newCustomers, 2, 'B and C bought for the first time in November'); assert.equal(r.returningCustomers, 1, 'A came back');
  assert.equal(r.repeatRate, 2 / 4, 'A and C bought twice, out of 4 buyers');
  assert.equal(r.coverage, 4 / 5, '4 of the 5 successful sales in November belong to a known customer');
  assert.equal(r.customerRevenue, 2000 + 3000 + 500 + 500, 'only linked, successful November orders');
  assert.equal(r.newRevenue, 4000); assert.equal(r.returningRevenue, 2000); assert.equal(r.newRevenue + r.returningRevenue, r.customerRevenue, 'new + returning = customer revenue (no double counting)');
  assert.equal(r.aov, 6000 / 4); assert.equal(r.cac, 1500, 'estimated: 3000 spend / 2 new customers');
  assert.equal(r.customerProfit, 6000 - 4 * 400 - 4 * 100 - 100 + 100, 'cancelled order cost nothing and no courier cost was entered on it');
  assert.equal(intelWithoutSpend(), null, 'no spend or no new customers: no CAC, never zero');
  assert.equal(r.lifetimeValue, (3000 + 3000 + 1000 + 1300) / 4, 'observed lifetime revenue per buyer, refunds deducted');
  assert.equal(r.bySegment.reduce((s, x) => s + x.customers, 0), 3, 'every buyer in the period is in exactly one type');
  assert.equal(r.bySegment.reduce((s, x) => s + x.revenue, 0), r.customerRevenue, 'type revenue adds up to customer revenue');
  assert.equal(r.trend.length, 6); assert.equal(r.trend[5].month, '2026-11'); assert.equal(r.trend[5].cancelled, 1); assert.equal(r.trend[4].refunds, 200, 'refunds by month, from real orders');
  const ch = customerIntelligence(orders, range, OPT, 3000, { A: 'facebook', B: 'facebook' });
  assert.deepEqual(ch.byChannel.map((c) => [c.channel, c.customers, c.revenue]), [['facebook', 2, 5000], ['Not tracked', 1, 1000]], 'revenue by channel; customers with no tracked source are shown as Not tracked, never guessed');
  assert.equal(ch.byChannel.reduce((s, c) => s + c.revenue, 0), ch.customerRevenue, 'channels add up to customer revenue');
  function intelWithoutSpend() { return customerIntelligence(orders, range, OPT, 0).cac; }
  // nothing linked yet (before the first re-sync): everything is zero/null, not invented
  const none = customerIntelligence(orders.map((x) => ({ ...x, customer_id: null })), range, OPT, 3000);
  assert.equal(none.totalCustomers, 0); assert.equal(none.repeatRate, null); assert.equal(none.lifetimeValue, null); assert.equal(none.cac, null); assert.equal(none.coverage, 0);
  // profit/revenue are the SAME numbers the dashboard prints
  const dash = profit(orders.filter((x) => x.customer_id && x.order_date >= range.from && x.order_date <= range.to), OPT, 0);
  assert.equal(r.customerRevenue, dash.revenueBase); assert.equal(r.customerProfit, dash.contribution);
}
console.log('CRM tests passed');
