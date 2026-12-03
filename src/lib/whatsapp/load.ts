import { createClient } from '@/lib/supabase/server';
import { loadCustomers } from '@/lib/crm/load';
import { loadCustomSegments, segmentMembership } from '@/lib/crm/segment-data';
import { abandonedIds } from '@/lib/crm/journey';
import { DEFAULT_SEGMENTS } from '@/lib/crm/segments';
import { loadOrders } from '@/lib/load-orders';
import { loadCheckoutEvents, loadSite } from '@/lib/tracking/load';
import { localISO } from '@/lib/dates';

export interface WaConnView { id: string; waba_id: string | null; phone_number_id: string | null; display_phone: string | null; verified_name: string | null; quality_rating: string | null; tx_optin_confirmed: boolean; status: 'needs_setup' | 'connected' | 'needs_attention'; status_detail: string | null; last_checked_at: string | null; templates_synced_at: string | null }
export interface WaTemplateRow { id: string; name: string; language: string; category: string; status: string; rejected_reason: string | null; body: string; param_count: number; supported: boolean; unsupported_reason: string | null; synced_at: string }
export interface WaRuleRow { id: string; event: string; template_id: string; params: string[]; enabled: boolean }
export interface WaCampaignRow { id: string; name: string; template_id: string | null; params: string[]; audience: string; status: string; scheduled_at: string | null; queued_at: string | null; finished_at: string | null; total_recipients: number; created_at: string }
export interface WaStats { queued: number; sent: number; delivered: number; read: number; failed: number; skipped: number }
export interface WaMessage { id: string; direction: 'in' | 'out'; kind: string; phone: string; body: string; msg_type: string; status: string; skip_reason: string | null; error: string | null; error_code: string | null; provider: string; template_id: string | null; campaign_id: string | null; occurred_at: string; customer_id: string | null }
const missing = (m?: string | null) => !!m && /whatsapp_|schema cache|does not exist|42P01|PGRST205/i.test(m);
const CAMP_COLS = 'id,name,template_id,params,audience,status,scheduled_at,queued_at,finished_at,total_recipients,created_at';
const MSG_COLS = 'id,direction,kind,phone,body,msg_type,status,skip_reason,error,error_code,provider,template_id,campaign_id,occurred_at,customer_id';

export async function loadWaConnection(projectId: string): Promise<{ conn: WaConnView | null; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('whatsapp_connections').select('id,waba_id,phone_number_id,display_phone,verified_name,quality_rating,tx_optin_confirmed,status,status_detail,last_checked_at,templates_synced_at').eq('project_id', projectId).maybeSingle();
  if (error) return { conn: null, needsMigration: missing(error.message), error: missing(error.message) ? null : error.message };
  return { conn: data as WaConnView | null, needsMigration: false, error: null };
}
export async function loadWaTemplates(projectId: string): Promise<{ templates: WaTemplateRow[]; rules: WaRuleRow[]; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const [t, r] = await Promise.all([
    supabase.from('whatsapp_templates').select('id,name,language,category,status,rejected_reason,body,param_count,supported,unsupported_reason,synced_at').eq('project_id', projectId).order('name'),
    supabase.from('whatsapp_rules').select('id,event,template_id,params,enabled').eq('project_id', projectId)]);
  const err = t.error ?? r.error;
  if (err) return { templates: [], rules: [], needsMigration: missing(err.message), error: missing(err.message) ? null : err.message };
  return { templates: (t.data ?? []) as WaTemplateRow[], rules: (r.data ?? []) as WaRuleRow[], needsMigration: false, error: null };
}
export async function loadWaCampaigns(projectId: string): Promise<{ campaigns: (WaCampaignRow & { stats: WaStats | null })[]; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('whatsapp_campaigns').select(CAMP_COLS).eq('project_id', projectId).order('created_at', { ascending: false }).limit(100);
  if (error) return { campaigns: [], needsMigration: missing(error.message), error: missing(error.message) ? null : error.message };
  const rows = (data ?? []) as WaCampaignRow[];
  const stats = await Promise.all(rows.map(async (c) => (c.status === 'draft' ? null : ((await supabase.rpc('wa_campaign_stats', { p_campaign: c.id })).data as WaStats | null))));
  return { campaigns: rows.map((c, i) => ({ ...c, stats: stats[i] })), needsMigration: false, error: null };
}
export async function loadWaCampaign(projectId: string, id: string): Promise<{ campaign: WaCampaignRow | null; stats: WaStats | null; skipReasons: Record<string, number> }> {
  const supabase = await createClient();
  const { data } = await supabase.from('whatsapp_campaigns').select(CAMP_COLS).eq('project_id', projectId).eq('id', id).maybeSingle();
  if (!data) return { campaign: null, stats: null, skipReasons: {} };
  const c = data as WaCampaignRow;
  const stats = c.status === 'draft' || c.status === 'scheduled' ? null : ((await supabase.rpc('wa_campaign_stats', { p_campaign: id })).data as WaStats | null);
  const { data: sk } = await supabase.from('whatsapp_messages').select('skip_reason').eq('campaign_id', id).eq('status', 'skipped').limit(5000);
  const reasons: Record<string, number> = {}; for (const r of sk ?? []) { const k = String((r as { skip_reason: string | null }).skip_reason ?? 'other'); reasons[k] = (reasons[k] ?? 0) + 1; }
  return { campaign: c, stats, skipReasons: reasons };
}
export interface WaAudienceOption { key: string; name: string; members: number; eligible: number }
/** Segments to choose from, with how many people are in each and how many of them agreed to WhatsApp marketing and have a number (the only ones who would receive it). */
export async function loadWaAudienceOptions(projectId: string, timezone: string): Promise<WaAudienceOption[]> {
  const [{ customers }, { orders }, { segments }, { site }, events] = await Promise.all([loadCustomers(projectId), loadOrders(projectId), loadCustomSegments(projectId), loadSite(projectId), loadCheckoutEvents(projectId)]);
  const { members } = segmentMembership(customers, orders, segments, localISO(new Date(), timezone), abandonedIds(events, orders));
  const live = customers.filter((c) => !c.deleted_at), by = new Map(live.map((c) => [c.id, c]));
  const count = (ids: Iterable<string>) => { let m = 0, e = 0; for (const id of ids) { const c = by.get(id); if (!c) continue; m++; if (c.whatsapp_marketing_consent === 'subscribed' && (c.whatsapp_phone || c.phone_normalized)) e++; } return { m, e }; };
  const opts: WaAudienceOption[] = [{ key: 'all', name: 'All customers', ...(({ m, e }) => ({ members: m, eligible: e }))(count(by.keys())) }];
  for (const d of DEFAULT_SEGMENTS) { if (d.key === 'all' || (!d.available && !(d.key === 'abandoned_cart' && site?.enabled))) continue; const { m, e } = count(members.get(d.key) ?? []); opts.push({ key: d.key, name: d.name, members: m, eligible: e }); }
  for (const s of segments) { const { m, e } = count(members.get(`custom:${s.id}`) ?? []); opts.push({ key: `custom:${s.id}`, name: s.name, members: m, eligible: e }); }
  return opts;
}
export interface WaThread { customer_id: string | null; name: string; phone: string; last_at: string; last_body: string; last_direction: 'in' | 'out'; window_open: boolean; opted_out: boolean; unread_hint: boolean }
/** One row per phone number, newest conversation first. The 24-hour window is open while the customer's last message is under a day old. */
export async function loadWaThreads(projectId: string): Promise<{ threads: WaThread[]; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('whatsapp_messages').select(MSG_COLS).eq('project_id', projectId).neq('status', 'skipped').order('occurred_at', { ascending: false }).limit(1500);
  if (error) return { threads: [], needsMigration: missing(error.message), error: missing(error.message) ? null : error.message };
  const rows = (data ?? []) as WaMessage[], by = new Map<string, WaMessage[]>();
  for (const m of rows) { const a = by.get(m.phone); if (a) a.push(m); else by.set(m.phone, [m]); }
  const ids = [...new Set(rows.map((m) => m.customer_id).filter((x): x is string => !!x))];
  const { data: cu } = ids.length ? await supabase.from('customers').select('id,name,whatsapp_marketing_consent').in('id', ids) : { data: [] };
  const names = new Map(((cu ?? []) as { id: string; name: string | null; whatsapp_marketing_consent: string }[]).map((c) => [c.id, c]));
  const now = Date.now();
  const threads = [...by.entries()].map(([phone, ms]) => { const last = ms[0], lastIn = ms.find((m) => m.direction === 'in'), cust = ms.find((m) => m.customer_id)?.customer_id ?? null, c = cust ? names.get(cust) : null;
    return { customer_id: cust, name: c?.name || phone, phone, last_at: last.occurred_at, last_body: last.body.slice(0, 140), last_direction: last.direction, window_open: !!lastIn && now - Date.parse(lastIn.occurred_at) < 24 * 3600_000, opted_out: c?.whatsapp_marketing_consent === 'unsubscribed', unread_hint: last.direction === 'in' }; });
  return { threads: threads.sort((a, b) => b.last_at.localeCompare(a.last_at)).slice(0, 200), needsMigration: false, error: null };
}
/** The full conversation with one customer or phone number (both directions), oldest first. Empty if WhatsApp is not set up yet. */
export async function loadWaMessages(projectId: string, who: { customerId?: string; phone?: string }): Promise<{ messages: WaMessage[]; windowOpen: boolean }> {
  const supabase = await createClient();
  let q = supabase.from('whatsapp_messages').select(MSG_COLS).eq('project_id', projectId);
  q = who.customerId ? q.eq('customer_id', who.customerId) : q.eq('phone', who.phone ?? '');
  const { data, error } = await q.order('occurred_at', { ascending: false }).limit(300);
  if (error) return { messages: [], windowOpen: false };
  const rows = (data ?? []) as WaMessage[], lastIn = rows.find((m) => m.direction === 'in');
  return { messages: rows.slice().reverse(), windowOpen: !!lastIn && Date.now() - Date.parse(lastIn.occurred_at) < 24 * 3600_000 };
}
