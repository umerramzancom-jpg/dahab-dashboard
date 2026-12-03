import { createClient } from '@/lib/supabase/server';
import { loadCustomers } from '@/lib/crm/load';
import { loadCustomSegments, segmentMembership } from '@/lib/crm/segment-data';
import { abandonedIds } from '@/lib/crm/journey';
import { DEFAULT_SEGMENTS } from '@/lib/crm/segments';
import { loadOrders } from '@/lib/load-orders';
import { loadCheckoutEvents, loadSite } from '@/lib/tracking/load';
import { localISO } from '@/lib/dates';

export interface ConnView { id: string; from_email: string | null; from_name: string | null; reply_to: string | null; postal_address: string | null; status: 'needs_setup' | 'connected' | 'needs_attention'; status_detail: string | null; domain_status: string | null; last_checked_at: string | null }
export interface TemplateRow { id: string; name: string; kind: 'transactional' | 'promotional'; event: string | null; subject: string; body: string; button_text: string | null; button_url: string | null; enabled: boolean }
export interface CampaignRow { id: string; name: string; template_id: string | null; subject: string; body: string; button_text: string | null; button_url: string | null; featured_product: string | null; audience: string; status: string; scheduled_at: string | null; queued_at: string | null; finished_at: string | null; total_recipients: number; created_at: string }
export interface Stats { queued: number; sent: number; delivered: number; bounced: number; complained: number; failed: number; skipped: number; opened: number; clicked: number }
const missing = (m?: string | null) => !!m && /email_|message_logs|schema cache|does not exist|42P01|PGRST205/i.test(m);
const CAMP_COLS = 'id,name,template_id,subject,body,button_text,button_url,featured_product,audience,status,scheduled_at,queued_at,finished_at,total_recipients,created_at';

export async function loadConnection(projectId: string): Promise<{ conn: ConnView | null; suppressed: number; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('email_connections').select('id,from_email,from_name,reply_to,postal_address,status,status_detail,domain_status,last_checked_at').eq('project_id', projectId).maybeSingle();
  if (error) return { conn: null, suppressed: 0, needsMigration: missing(error.message), error: missing(error.message) ? null : error.message };
  const { count } = await supabase.from('email_suppressions').select('email_normalized', { count: 'exact', head: true }).eq('project_id', projectId);
  return { conn: data as ConnView | null, suppressed: count ?? 0, needsMigration: false, error: null };
}
export async function loadTemplates(projectId: string): Promise<{ templates: TemplateRow[]; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('email_templates').select('id,name,kind,event,subject,body,button_text,button_url,enabled').eq('project_id', projectId).order('created_at');
  if (error) return { templates: [], needsMigration: missing(error.message), error: missing(error.message) ? null : error.message };
  return { templates: (data ?? []) as TemplateRow[], needsMigration: false, error: null };
}
export async function loadCampaigns(projectId: string): Promise<{ campaigns: (CampaignRow & { stats: Stats | null })[]; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('email_campaigns').select(CAMP_COLS).eq('project_id', projectId).order('created_at', { ascending: false }).limit(100);
  if (error) return { campaigns: [], needsMigration: missing(error.message), error: missing(error.message) ? null : error.message };
  const rows = (data ?? []) as CampaignRow[];
  const stats = await Promise.all(rows.map(async (c) => (c.status === 'draft' ? null : ((await supabase.rpc('email_campaign_stats', { p_campaign: c.id })).data as Stats | null))));
  return { campaigns: rows.map((c, i) => ({ ...c, stats: stats[i] })), needsMigration: false, error: null };
}
export async function loadCampaign(projectId: string, id: string): Promise<{ campaign: CampaignRow | null; stats: Stats | null; skipReasons: Record<string, number> }> {
  const supabase = await createClient();
  const { data } = await supabase.from('email_campaigns').select(CAMP_COLS).eq('project_id', projectId).eq('id', id).maybeSingle();
  if (!data) return { campaign: null, stats: null, skipReasons: {} };
  const c = data as CampaignRow;
  const stats = c.status === 'draft' || c.status === 'scheduled' ? null : ((await supabase.rpc('email_campaign_stats', { p_campaign: id })).data as Stats | null);
  const { data: sk } = await supabase.from('message_logs').select('skip_reason').eq('campaign_id', id).eq('status', 'skipped').limit(5000);
  const reasons: Record<string, number> = {}; for (const r of sk ?? []) { const k = String((r as { skip_reason: string | null }).skip_reason ?? 'other'); reasons[k] = (reasons[k] ?? 0) + 1; }
  return { campaign: c, stats, skipReasons: reasons };
}
export interface AudienceOption { key: string; name: string; members: number; eligible: number }
/** Segments to choose from, with how many people are in each and how many of them agreed to marketing email (the only ones who would receive it). */
export async function loadAudienceOptions(projectId: string, timezone: string): Promise<AudienceOption[]> {
  const [{ customers }, { orders }, { segments }, { site }, events] = await Promise.all([loadCustomers(projectId), loadOrders(projectId), loadCustomSegments(projectId), loadSite(projectId), loadCheckoutEvents(projectId)]);
  const { members } = segmentMembership(customers, orders, segments, localISO(new Date(), timezone), abandonedIds(events, orders));
  const live = customers.filter((c) => !c.deleted_at), by = new Map(live.map((c) => [c.id, c]));
  const count = (ids: Iterable<string>) => { let m = 0, e = 0; for (const id of ids) { const c = by.get(id); if (!c) continue; m++; if (c.email_marketing_consent === 'subscribed' && c.email) e++; } return { m, e }; };
  const opts: AudienceOption[] = [{ key: 'all', name: 'All customers', ...(({ m, e }) => ({ members: m, eligible: e }))(count(by.keys())) }];
  for (const d of DEFAULT_SEGMENTS) { if (d.key === 'all' || (!d.available && !(d.key === 'abandoned_cart' && site?.enabled))) continue; const { m, e } = count(members.get(d.key) ?? []); opts.push({ key: d.key, name: d.name, members: m, eligible: e }); }
  for (const s of segments) { const { m, e } = count(members.get(`custom:${s.id}`) ?? []); opts.push({ key: `custom:${s.id}`, name: s.name, members: m, eligible: e }); }
  return opts;
}
