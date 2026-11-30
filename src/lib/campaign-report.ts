// One source of truth for a campaign's results: used by the results page, CSV export and PDF report.
import { adKpis, classifyAd, unitEconomics, winningRoas, type Verdict, type WinnerRules } from './calc.ts';
import { CREATIVES, TARGETING, labelOf } from './enums.ts';
import { profit, type Order, type Profit, type ProfitOptions } from './orders.ts';
import { adRows, adSetRows, aggregate, campaignRows, mixedLevels, type Agg, type MetricRow } from './rollup.ts';

export type RowVerdict = Verdict | 'setup';
export interface ReportRow {
  key: string; title: string; sub: string; group?: string; agg: Agg; k: ReturnType<typeof adKpis>; est: number | null; verdict: RowVerdict; lostPct: number | null;
}
export interface ReportInput {
  campaign: { id: string; name: string };
  product: { name: string; selling_price: number; costs: { cost_key: string; basis: 'fixed' | 'pct_selling_price' | 'pct_order_revenue'; value: number }[] } | null;
  adSets: { id: string; campaign_id: string; name: string; targeting_type: string | null }[];
  ads: { id: string; ad_set_id: string; name: string; creative_type: string | null; creative_angle: string | null }[];
  metrics: MetricRow[]; orders: Order[]; rules: WinnerRules; opt: ProfitOptions;
}

export function buildCampaignReport(i: ReportInput) {
  const sets = i.adSets.filter((s) => s.campaign_id === i.campaign.id);
  const setIds = new Set(sets.map((s) => s.id));
  const ads = i.ads.filter((a) => setIds.has(a.ad_set_id));
  const rows = i.metrics.filter((m) => m.campaign_id === i.campaign.id);
  const idsOf = (sid: string) => ads.filter((a) => a.ad_set_id === sid).map((a) => a.id);

  const lines = i.product ? i.product.costs.map((c) => ({ key: c.cost_key, basis: c.basis, value: Number(c.value) })) : [];
  const ue = i.product && lines.length > 0 ? unitEconomics(i.product.selling_price, lines) : null;
  const be = ue && ue.viable ? ue.breakevenRoas : null;
  const target = winningRoas(be, i.rules.multiplier);

  const row = (key: string, title: string, sub: string, agg: Agg, group?: string): ReportRow => {
    const k = adKpis(agg);
    const est = ue && ue.marginPct !== null ? (agg.value - agg.refunds) * ue.marginPct / 100 - agg.spend : null;
    const verdict: RowVerdict = !ue ? 'setup' : agg.spend === 0 ? 'needs_more_data' : classifyAd(agg, be, agg.days, i.rules, est ?? undefined);
    return { key, title, sub, group, agg, k, est, verdict, lostPct: agg.purchases > 0 ? ((agg.cancelled + agg.rto) / agg.purchases) * 100 : null };
  };
  const campAgg = aggregate(campaignRows(rows, i.campaign.id, sets.map((s) => ({ id: s.id, adIds: idsOf(s.id) }))));
  const audiences = sets.map((s) => row(s.id, s.name, labelOf(TARGETING, s.targeting_type), aggregate(adSetRows(rows, s.id, idsOf(s.id)))));
  const creatives = ads.map((a) => row(a.id, a.name, [labelOf(CREATIVES, a.creative_type), a.creative_angle].filter((x) => x && x !== '—').join(' · '), aggregate(adRows(rows, a.id)), sets.find((s) => s.id === a.ad_set_id)?.name));
  const types = new Map<string, MetricRow[]>();
  for (const a of ads) types.set(a.creative_type ?? 'none', [...(types.get(a.creative_type ?? 'none') ?? []), ...adRows(rows, a.id)]);
  const byType = [...types.entries()].map(([k, r]) => row(k, k === 'none' ? 'Creative type not set' : labelOf(CREATIVES, k), '', aggregate(r)));
  const real: Profit = profit(i.orders.filter((o) => o.campaign_id === i.campaign.id), i.opt, campAgg.spend);
  return { ue, be, target, total: row(i.campaign.id, i.campaign.name, '', campAgg), audiences, creatives, byType, real, mixed: mixedLevels(rows) };
}

export const REPORT_CSV_HEADERS = ['table', 'group', 'name', 'type', 'spend', 'purchases', 'attributed_value', 'refunds', 'roas', 'cpa', 'ctr_pct', 'cpc', 'cpm', 'days_with_spend', 'cancelled', 'rto', 'est_contribution_after_ads', 'status'];
export function reportCsvRows(rep: ReturnType<typeof buildCampaignReport>) {
  return ([['audience', rep.audiences], ['creative', rep.creatives], ['creative_type', rep.byType]] as const).flatMap(([name, rows]) =>
    rows.map((x) => [name, x.group ?? '', x.title, x.sub, x.agg.spend, x.agg.purchases, x.agg.value, x.agg.refunds, x.k.roas, x.k.cpa, x.k.ctr, x.k.cpc, x.k.cpm, x.agg.days, x.agg.cancelled, x.agg.rto, x.est, x.verdict]));
}
