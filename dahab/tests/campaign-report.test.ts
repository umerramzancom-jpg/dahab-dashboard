import assert from 'node:assert/strict';
import { buildCampaignReport } from '../src/lib/campaign-report.ts';
import type { MetricRow } from '../src/lib/rollup.ts';
import type { Order } from '../src/lib/orders.ts';

let n = 0;
const mr = (o: Partial<MetricRow>): MetricRow => ({ id: String(++n), metric_date: '2026-11-01', campaign_id: 'C', ad_set_id: 'S1', ad_id: null, product_id: null, spend: 0, impressions: 0, reach: 0, link_clicks: 0, landing_page_views: 0, add_to_carts: 0, initiate_checkouts: 0, purchases: 0, attributed_value: 0, refunds: 0, cancelled_orders: 0, rto_orders: 0, ...o });
const metrics = [
  // A1: strong, 4 days. A2: strong ROAS but thin. A3 (set S2): below breakeven with volume
  ...[1, 2, 3, 4].map((d) => mr({ ad_id: 'A1', metric_date: `2026-11-0${d}`, spend: 500, purchases: 3, attributed_value: 3000 })),
  mr({ ad_id: 'A2', metric_date: '2026-11-01', spend: 500, purchases: 3, attributed_value: 3000 }),
  mr({ ad_id: 'A3', ad_set_id: 'S2', spend: 2000, purchases: 12, attributed_value: 3000, metric_date: '2026-11-02' }),
];
const base = {
  campaign: { id: 'C', name: 'Test' },
  product: { name: 'P', selling_price: 1000, costs: [{ cost_key: 'sourcing', basis: 'fixed' as const, value: 600 }] },
  adSets: [{ id: 'S1', campaign_id: 'C', name: 'Broad', targeting_type: 'broad' }, { id: 'S2', campaign_id: 'C', name: 'Interest', targeting_type: 'interest' }],
  ads: [{ id: 'A1', ad_set_id: 'S1', name: 'Ad1', creative_type: 'video', creative_angle: 'Gift' }, { id: 'A2', ad_set_id: 'S1', name: 'Ad2', creative_type: 'video', creative_angle: null }, { id: 'A3', ad_set_id: 'S2', name: 'Ad3', creative_type: 'image', creative_angle: null }],
  metrics, orders: [] as Order[], rules: { multiplier: 2, minPurchases: 10, minSpend: 1000, minDays: 3 }, opt: { countShipping: true, writeOffReturnedCost: false },
};
let r = buildCampaignReport(base);
assert.equal(r.be, 2.5); assert.equal(r.target, 5);
const ad = (k: string) => r.creatives.find((x) => x.key === k)!;
assert.equal(ad('A1').verdict, 'confirmed_winner');   // 6x, 12 purchases, 2000 spend, 4 days, positive est profit
assert.equal(ad('A2').verdict, 'potential_winner');   // 6x but 3 purchases / 500 spend / 1 day
assert.equal(ad('A3').verdict, 'below_breakeven');
assert.equal(ad('A1').est, 12000 * 0.4 - 2000);
// ad set rollup sums its ads (no double counting): S1 = 2000 + 500 spend
const s1 = r.audiences.find((x) => x.key === 'S1')!;
assert.equal(s1.agg.spend, 2500); assert.equal(s1.agg.purchases, 15); assert.equal(s1.agg.days, 4);
assert.equal(s1.verdict, 'confirmed_winner');
assert.equal(r.total.agg.spend, 4500);
assert.equal(r.byType.find((x) => x.title === 'Video')!.agg.spend, 2500);
// raising the multiplier turns the winner into "needs more data" (6x < 3 * 2.5 = 7.5x)
r = buildCampaignReport({ ...base, rules: { ...base.rules, multiplier: 3 } });
assert.equal(r.creatives.find((x) => x.key === 'A1')!.verdict, 'needs_more_data');
// no product / no costs / non-viable product
assert.equal(buildCampaignReport({ ...base, product: null }).total.verdict, 'setup');
assert.equal(buildCampaignReport({ ...base, product: { ...base.product, costs: [] } }).be, null);
r = buildCampaignReport({ ...base, product: { ...base.product, costs: [{ cost_key: 'sourcing', basis: 'fixed' as const, value: 1200 }] } });
assert.equal(r.be, null); assert.equal(r.creatives[0].verdict, 'no_viable_breakeven');
// campaign with no data is safe
r = buildCampaignReport({ ...base, metrics: [] });
assert.equal(r.total.agg.spend, 0); assert.equal(r.total.verdict, 'needs_more_data'); assert.equal(r.total.k.roas, null);
console.log('all campaign-report tests passed');
