import { createClient } from '@/lib/supabase/server';
import { JOURNEY_COLS, type JourneyEvent } from '@/lib/crm/journey';

export interface SiteView { id: string; public_key: string; allowed_hosts: string[]; enabled: boolean; consent_mode: 'required' | 'not_required'; retention_days: number }
const missing = (m?: string | null) => !!m && /tracking_|schema cache|does not exist|42P01|PGRST205/i.test(m);

export async function loadSite(projectId: string): Promise<{ site: SiteView | null; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('tracking_sites').select('id,public_key,allowed_hosts,enabled,consent_mode,retention_days').eq('project_id', projectId).maybeSingle();
  if (error) return { site: null, needsMigration: missing(error.message), error: missing(error.message) ? null : error.message };
  return { site: (data as SiteView | null), needsMigration: false, error: null };
}
export interface SiteStats { events7d: number; pageViews7d: number; lastBrowser: string | null; lastWebhook: string | null; linkedVisitors: number }
export async function loadStats(projectId: string): Promise<SiteStats> {
  const supabase = await createClient();
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;
  const last = async (source: string) => { const { data } = await supabase.from('tracking_events').select('occurred_at').eq('project_id', projectId).eq('source', source).order('occurred_at', { ascending: false }).limit(1); return (data?.[0]?.occurred_at as string | undefined) ?? null; };
  const [events7d, pageViews7d, linkedVisitors, lastBrowser, lastWebhook] = await Promise.all([
    count(supabase.from('tracking_events').select('id', { count: 'exact', head: true }).eq('project_id', projectId).gte('occurred_at', since)),
    count(supabase.from('tracking_events').select('id', { count: 'exact', head: true }).eq('project_id', projectId).eq('type', 'page_view').gte('occurred_at', since)),
    count(supabase.from('visitor_links').select('visitor_id', { count: 'exact', head: true }).eq('project_id', projectId)), last('browser'), last('webhook')]);
  return { events7d, pageViews7d, lastBrowser, lastWebhook, linkedVisitors };
}
export async function loadJourney(projectId: string, customerId: string): Promise<JourneyEvent[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('tracking_events').select(JOURNEY_COLS).eq('project_id', projectId).eq('customer_id', customerId).order('occurred_at', { ascending: false }).limit(500);
  return error ? [] : ((data ?? []) as JourneyEvent[]);
}
/** Checkout events of known customers in the last 30 days (for the abandoned-cart segment). Empty when tracking is not installed. */
export async function loadCheckoutEvents(projectId: string): Promise<{ customer_id: string | null; type: string; occurred_at: string }[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('tracking_events').select('customer_id,type,occurred_at').eq('project_id', projectId).in('type', ['checkout_started', 'checkout_abandoned']).not('customer_id', 'is', null)
    .gte('occurred_at', new Date(Date.now() - 30 * 86400000).toISOString()).limit(5000);
  return error ? [] : (data ?? []);
}
/** Acquisition channel per customer (source of the first tracked visit). Empty before tracking exists. */
export async function loadAcquisition(projectId: string): Promise<Record<string, string>> {
  const supabase = await createClient();
  const out: Record<string, string> = {};
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await supabase.from('customers').select('id,acquisition_source').eq('project_id', projectId).not('acquisition_source', 'is', null).order('id').range(from, from + 999);
    if (error || !data) break;
    for (const r of data) if (r.acquisition_source) out[r.id as string] = r.acquisition_source as string;
    if (data.length < 1000) break;
  }
  return out;
}
