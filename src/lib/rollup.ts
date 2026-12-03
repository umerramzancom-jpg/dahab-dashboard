// Aggregation of Meta-attributed daily rows. Pure functions.
// RULE (avoids double counting): a row's level is its most specific id (ad > ad set > campaign).
// A parent's totals use rows entered AT the parent's level if any exist, otherwise the sum of its children's rows.
import type { AdMetrics } from './calc';

export interface MetricRow {
  id: string; metric_date: string; campaign_id: string | null; ad_set_id: string | null; ad_id: string | null; product_id: string | null;
  spend: number; impressions: number; reach: number; link_clicks: number; landing_page_views: number;
  add_to_carts: number; initiate_checkouts: number; purchases: number; attributed_value: number;
  refunds: number; cancelled_orders: number; rto_orders: number;
  source?: 'manual' | 'meta';
}
export type Level = 'ad' | 'adset' | 'campaign';
export const rowLevel = (r: Pick<MetricRow, 'ad_id' | 'ad_set_id'>): Level => (r.ad_id ? 'ad' : r.ad_set_id ? 'adset' : 'campaign');

export interface Agg extends AdMetrics { refunds: number; cancelled: number; rto: number; addToCarts: number; checkouts: number; days: number }
export function aggregate(rows: MetricRow[]): Agg {
  const a: Agg = { spend: 0, impressions: 0, reach: 0, clicks: 0, lpv: 0, purchases: 0, value: 0, refunds: 0, cancelled: 0, rto: 0, addToCarts: 0, checkouts: 0, days: 0 };
  const dates = new Set<string>();
  for (const r of rows) {
    a.spend += r.spend; a.impressions += r.impressions; a.reach += r.reach; a.clicks += r.link_clicks; a.lpv += r.landing_page_views;
    a.purchases += r.purchases; a.value += r.attributed_value; a.refunds += r.refunds; a.cancelled += r.cancelled_orders; a.rto += r.rto_orders;
    a.addToCarts += r.add_to_carts; a.checkouts += r.initiate_checkouts;
    if (r.spend > 0) dates.add(r.metric_date);
  }
  a.days = dates.size;
  return a;
}
export const adRows = (rows: MetricRow[], adId: string) => rows.filter((r) => r.ad_id === adId);
export function adSetRows(rows: MetricRow[], adSetId: string, adIds: string[]): MetricRow[] {
  const direct = rows.filter((r) => rowLevel(r) === 'adset' && r.ad_set_id === adSetId);
  return direct.length ? direct : rows.filter((r) => r.ad_id !== null && adIds.includes(r.ad_id));
}
export function campaignRows(rows: MetricRow[], campaignId: string, adSets: { id: string; adIds: string[] }[]): MetricRow[] {
  const direct = rows.filter((r) => rowLevel(r) === 'campaign' && r.campaign_id === campaignId);
  return direct.length ? direct : adSets.flatMap((s) => adSetRows(rows, s.id, s.adIds));
}
/** True when one campaign has rows at more than one level (totals then use only the highest level present). */
export const mixedLevels = (rows: MetricRow[]) => new Set(rows.map(rowLevel)).size > 1;

/** Totals across the given campaigns, with the no-double-counting rule applied per campaign. */
export function totalAgg(rows: MetricRow[], campaignIds: string[], adSets: { id: string; campaign_id: string }[], ads: { id: string; ad_set_id: string }[]) {
  const t = { spend: 0, value: 0, purchases: 0 };
  for (const cid of campaignIds) {
    const sets = adSets.filter((s) => s.campaign_id === cid).map((s) => ({ id: s.id, adIds: ads.filter((a) => a.ad_set_id === s.id).map((a) => a.id) }));
    const a = aggregate(campaignRows(rows.filter((r) => r.campaign_id === cid), cid, sets));
    t.spend += a.spend; t.value += a.value; t.purchases += a.purchases;
  }
  return t;
}
export const totalSpend = (...args: Parameters<typeof totalAgg>) => totalAgg(...args).spend;
