import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { buildCampaignPdf } from '../src/lib/pdf.ts';
import { buildCampaignReport } from '../src/lib/campaign-report.ts';

const mr = (o: object) => ({ id: Math.random().toString(), metric_date: '2026-11-01', campaign_id: 'C', ad_set_id: 'S1', ad_id: 'A1', product_id: null, spend: 500, impressions: 40000, reach: 25000, link_clicks: 600, landing_page_views: 480, add_to_carts: 50, initiate_checkouts: 30, purchases: 3, attributed_value: 3000, refunds: 0, cancelled_orders: 0, rto_orders: 0, ...o });
const report = buildCampaignReport({
  campaign: { id: 'C', name: 'Nov "Audience" Test – 2026' }, product: { name: 'P', selling_price: 1000, costs: [{ cost_key: 'sourcing', basis: 'fixed', value: 600 }] },
  adSets: [{ id: 'S1', campaign_id: 'C', name: 'Broad', targeting_type: 'broad' }], ads: [{ id: 'A1', ad_set_id: 'S1', name: 'Ad1', creative_type: 'video', creative_angle: 'Gift' }],
  metrics: [1, 2, 3, 4].map((d) => mr({ metric_date: `2026-11-0${d}` })) as never, orders: [], rules: { multiplier: 2, minPurchases: 10, minSpend: 1000, minDays: 3 }, opt: { countShipping: true, writeOffReturnedCost: false },
});
const doc = await buildCampaignPdf({ projectName: 'DAHAB Jewelry', campaignName: 'Nov "Audience" Test – 2026', status: 'active', budgetType: 'ABO', startDate: '2026-11-01', endDate: null, productName: 'P', currency: 'PKR', multiplier: 2, minPurchases: 10, minSpend: 1000, minDays: 3, countShipping: true, report, generatedAt: '2026-11-27' });
const bytes = Buffer.from(doc.output('arraybuffer'));
assert.equal(bytes.subarray(0, 5).toString(), '%PDF-'); assert.ok(doc.getNumberOfPages() >= 1); assert.ok(bytes.length > 3000);
writeFileSync('/tmp/report.pdf', bytes);
console.log('all pdf tests passed, pages:', doc.getNumberOfPages());
