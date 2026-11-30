import assert from 'node:assert/strict';
import { stateToLines, rowsToState, PRODUCT_KEYS, ALL_KEYS } from '../src/lib/costs.ts';

// blank = not included
let r = stateToLines({ sourcing: { basis: 'fixed', value: '250' }, packaging: { basis: 'fixed', value: '  ' } }, ALL_KEYS);
assert.deepEqual(r.lines, [{ key: 'sourcing', basis: 'fixed', value: 250 }]); assert.deepEqual(r.errors, {});
// invalid inputs
r = stateToLines({ sourcing: { basis: 'fixed', value: '-1' }, delivery: { basis: 'fixed', value: 'abc' }, gateway_fee: { basis: 'pct_selling_price', value: '101' } }, ALL_KEYS);
assert.equal(r.lines.length, 0); assert.deepEqual(Object.keys(r.errors).sort(), ['delivery', 'gateway_fee', 'sourcing']);
// 100% is allowed, 0 is allowed
r = stateToLines({ rent: { basis: 'pct_order_revenue', value: '100' }, utilities: { basis: 'fixed', value: '0' } }, ALL_KEYS);
assert.equal(r.lines.length, 2); assert.deepEqual(r.errors, {});
// only requested keys are read: product form must not touch delivery etc.
r = stateToLines({ sourcing: { basis: 'fixed', value: '1' }, delivery: { basis: 'fixed', value: '9' } }, PRODUCT_KEYS);
assert.deepEqual(r.lines.map((l) => l.key), ['sourcing']);
const st = rowsToState([{ cost_key: 'sourcing', basis: 'fixed', value: 250 }, { cost_key: 'delivery', basis: 'fixed', value: 180 }], PRODUCT_KEYS);
assert.deepEqual(Object.keys(st), ['sourcing']);
console.log('all cost tests passed');
