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
console.log('CRM tests passed');
