import assert from 'node:assert/strict';
import { parseCsv, toRecords, csvCell } from '../src/lib/csv.ts';
import { parseOrders, TEMPLATE } from '../src/lib/order-import.ts';

// CSV parsing edge cases
assert.deepEqual(parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n'), [['a', 'b'], ['x,1', 'he said "hi"']]);
assert.deepEqual(parseCsv('\uFEFFa,b\n1,2'), [['a', 'b'], ['1', '2']]);
assert.deepEqual(parseCsv('a\n"line1\nline2"\n\n'), [['a'], ['line1\nline2']]);
assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"'); assert.equal(csvCell(-5), '-5'); assert.equal(csvCell('a,b'), '"a,b"');

const ctx = {
  products: [
    { id: 'P7', name: 'Ring 700', sku: 'SKU-700', selling_price: 700, costs: [{ cost_key: 'sourcing', basis: 'fixed', value: 250 }, { cost_key: 'packaging', basis: 'fixed', value: 14 }] },
    { id: 'P3', name: 'Ring 300', sku: 'SKU-300', selling_price: 300, costs: [] },
  ],
  campaigns: [{ id: 'C1', name: 'Nov Test' }],
};
const run = (csv: string) => parseOrders(toRecords(parseCsv(csv)).records, ctx);

// the shipped template parses cleanly (SKU-300 has no saved costs => warning, not error)
let r = run(TEMPLATE);
assert.equal(r.errors.length, 0); assert.equal(r.orders.length, 2); assert.equal(r.warnings.length, 1);
assert.equal(r.orders[0].items[0].unit_cost, 264); assert.deepEqual(r.orders[0].costs, [{ type: 'delivery', amount: 180 }]);
assert.equal(r.orders[1].order.status, 'rto');

// multi-line order: items grouped, order-level fields from first row
r = run('order_id,order_date,product_sku,quantity,unit_price,discount,status,payment_status\nA1,2026-11-02,SKU-700,1,,50,delivered,collected\nA1,,SKU-300,2,300,,,\n');
assert.equal(r.errors.length, 0); assert.equal(r.orders.length, 1); assert.equal(r.orders[0].items.length, 2);
assert.equal(r.orders[0].items[0].unit_price, 700); assert.equal(r.orders[0].order.discount, 50);

// conflicting order-level value on a later row, bad date, bad status, unknown sku, bad qty, bad campaign: whole order rejected
r = run('order_id,order_date,product_sku,quantity,status\nB1,2026-11-02,SKU-700,1,delivered\nB1,2026-11-02,SKU-700,1,cancelled\n');
assert.equal(r.orders.length, 0); assert.ok(r.errors[0].message.includes('differs'));
r = run('order_id,order_date,product_sku,quantity\nC1,2026-02-30,SKU-700,1\nC2,02/11/2026,SKU-700,1\n');
assert.equal(r.orders.length, 0); assert.equal(r.errors.length, 2);
r = run('order_id,order_date,product_sku,quantity,status,campaign\nD1,2026-11-02,SKU-700,1,shipped2,\nD2,2026-11-02,NOPE,1,,\nD3,2026-11-02,SKU-700,0,,\nD4,2026-11-02,SKU-700,1,,Ghost\nD5,2026-11-02,SKU-700,1,,nov test\n');
assert.equal(r.orders.length, 1); assert.equal(r.orders[0].order.campaign_id, 'C1'); assert.equal(r.errors.length, 4);
// unknown product by name needs a price, and warns that cost is 0
r = run('order_id,order_date,product_name,quantity,unit_price\nE1,2026-11-02,Mystery,1,\nE2,2026-11-02,Mystery,1,500\n');
assert.equal(r.orders.length, 1); assert.equal(r.errors.length, 1); assert.equal(r.warnings.length, 1);
// missing order_id, negative money
r = run('order_id,order_date,product_sku,quantity,discount\n,2026-11-02,SKU-700,1,\nF1,2026-11-02,SKU-700,1,-5\n');
assert.equal(r.orders.length, 0); assert.equal(r.errors.length, 2);
console.log('all import tests passed');
