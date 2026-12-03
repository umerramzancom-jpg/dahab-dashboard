import { createClient } from '@/lib/supabase/server';
import type { Ad, AdSet, Campaign } from '@/lib/types';
import type { MetricRow } from '@/lib/rollup';

const METRIC_COLS = 'id,metric_date,campaign_id,ad_set_id,ad_id,product_id,spend,impressions,reach,link_clicks,landing_page_views,add_to_carts,initiate_checkouts,purchases,attributed_value,refunds,cancelled_orders,rto_orders,source';
const N = (v: unknown) => Number(v ?? 0);

/** Supabase returns at most 1000 rows per request, so page until a short page comes back. */
export async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) return { rows, error: error.message };
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return { rows, error: null };
  }
}

export async function loadCampaignData(projectId: string, opts: { campaignId?: string } = {}) {
  const supabase = await createClient();
  const cq = supabase.from('campaigns').select('id,name,product_id,objective,budget_type,status,start_date,end_date,winning_multiplier,min_purchases,min_spend,min_days,source').eq('project_id', projectId).order('created_at', { ascending: false });
  const [c, s, a, m] = await Promise.all([
    opts.campaignId ? cq.eq('id', opts.campaignId) : cq,
    pageAll<AdSet>((f, t) => { const q = supabase.from('ad_sets').select('id,campaign_id,name,audience_hypothesis,targeting_type,audience_description,daily_budget,start_date,end_date,status').eq('project_id', projectId).order('created_at').order('id').range(f, t); return opts.campaignId ? q.eq('campaign_id', opts.campaignId) : q; }),
    pageAll<Ad & { ad_sets?: unknown }>((f, t) => supabase.from('ads').select('id,ad_set_id,name,creative_type,creative_angle,primary_text,headline,destination_url,status').eq('project_id', projectId).order('created_at').order('id').range(f, t)),
    pageAll<Record<string, unknown>>((f, t) => { const q = supabase.from('daily_ad_metrics').select(METRIC_COLS).eq('project_id', projectId).order('metric_date', { ascending: false }).order('id').range(f, t); return opts.campaignId ? q.eq('campaign_id', opts.campaignId) : q; }),
  ]);
  const campaigns: Campaign[] = (c.data ?? []).map((x) => ({ ...x, winning_multiplier: N(x.winning_multiplier), min_purchases: N(x.min_purchases), min_spend: N(x.min_spend), min_days: N(x.min_days) }));
  const adSets: AdSet[] = s.rows.map((x) => ({ ...x, daily_budget: x.daily_budget === null ? null : N(x.daily_budget) }));
  const setIds = new Set(adSets.map((x) => x.id));
  const ads: Ad[] = a.rows.filter((x) => !opts.campaignId || setIds.has(x.ad_set_id));
  const metrics: MetricRow[] = m.rows.map((r) => ({
    id: String(r.id), metric_date: String(r.metric_date), campaign_id: (r.campaign_id as string) ?? null, ad_set_id: (r.ad_set_id as string) ?? null,
    ad_id: (r.ad_id as string) ?? null, product_id: (r.product_id as string) ?? null,
    spend: N(r.spend), impressions: N(r.impressions), reach: N(r.reach), link_clicks: N(r.link_clicks), landing_page_views: N(r.landing_page_views),
    add_to_carts: N(r.add_to_carts), initiate_checkouts: N(r.initiate_checkouts), purchases: N(r.purchases), attributed_value: N(r.attributed_value),
    refunds: N(r.refunds), cancelled_orders: N(r.cancelled_orders), rto_orders: N(r.rto_orders), source: r.source === 'meta' ? 'meta' : 'manual',
  }));
  const error = c.error?.message ?? s.error ?? a.error ?? m.error ?? null;
  return { campaigns, adSets, ads, metrics, error };
}
