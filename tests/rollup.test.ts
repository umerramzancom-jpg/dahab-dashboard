import assert from 'node:assert/strict';
import { aggregate, campaignRows, adSetRows, mixedLevels, totalSpend, type MetricRow } from '../src/lib/rollup.ts';

let n = 0;
const row = (o: Partial<MetricRow>): MetricRow => ({ id: String(++n), metric_date: '2026-11-01', campaign_id: 'C', ad_set_id: null, ad_id: null, product_id: null,
  spend: 0, impressions: 0, reach: 0, link_clicks: 0, landing_page_views: 0, add_to_carts: 0, initiate_checkouts: 0, purchases: 0, attributed_value: 0,
  refunds: 0, cancelled_orders: 0, rto_orders: 0, ...o });
const sets = [{ id: 'S1', adIds: ['A1', 'A2'] }, { id: 'S2', adIds: ['A3'] }];

// only ad-level rows: roll up through ad sets, no double counting
const adOnly = [
  row({ ad_set_id: 'S1', ad_id: 'A1', spend: 100, purchases: 2, attributed_value: 1000 }),
  row({ ad_set_id: 'S1', ad_id: 'A2', spend: 50, purchases: 1, attributed_value: 400, metric_date: '2026-11-02' }),
  row({ ad_set_id: 'S2', ad_id: 'A3', spend: 30 }),
];
let a = aggregate(campaignRows(adOnly, 'C', sets));
assert.equal(a.spend, 180); assert.equal(a.purchases, 3); assert.equal(a.value, 1400); assert.equal(a.days, 2);
assert.equal(aggregate(adSetRows(adOnly, 'S1', ['A1', 'A2'])).spend, 150);

// campaign-level row present: it wins, ad rows are NOT added on top
const mixed = [...adOnly, row({ spend: 999, purchases: 9, attributed_value: 5000 })];
a = aggregate(campaignRows(mixed, 'C', sets));
assert.equal(a.spend, 999); assert.equal(a.purchases, 9);
assert.equal(mixedLevels(mixed), true); assert.equal(mixedLevels(adOnly), false);

// ad-set-level row beats its ad rows, other ad sets still roll up from ads
const mixed2 = [...adOnly, row({ ad_set_id: 'S1', spend: 500 })];
assert.equal(aggregate(adSetRows(mixed2, 'S1', ['A1', 'A2'])).spend, 500);
assert.equal(aggregate(campaignRows(mixed2, 'C', sets)).spend, 500 + 30);

// zero-spend days are not counted as test days; empty input is safe
assert.equal(aggregate([row({ spend: 0 })]).days, 0);
assert.equal(aggregate([]).spend, 0);
// totalSpend across campaigns applies the rule per campaign
const two = [row({ campaign_id: 'C', ad_set_id: 'S1', ad_id: 'A1', spend: 100 }), row({ campaign_id: 'C', spend: 40 }), row({ campaign_id: 'D', ad_set_id: 'T1', ad_id: 'B1', spend: 70 })];
assert.equal(totalSpend(two, ['C', 'D'], [{ id: 'S1', campaign_id: 'C' }, { id: 'T1', campaign_id: 'D' }], [{ id: 'A1', ad_set_id: 'S1' }, { id: 'B1', ad_set_id: 'T1' }]), 40 + 70);
assert.equal(totalSpend(two, [], [], []), 0);
console.log('all rollup tests passed');
