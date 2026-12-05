import { createClient } from '@/lib/supabase/server';

export interface ConfSettings { enabled: boolean; template_id: string | null; params: string[]; confirm_button: number; decline_button: number; ask_statuses: string[]; confirmed_wc_status: string; declined_wc_status: string; writeback: boolean; no_reply_hours: number; thank_you: boolean; thanks_yes: string | null; thanks_no: string | null; tracking_text: string | null; tracking_days: number }
export const DEFAULT_SETTINGS: ConfSettings = { enabled: false, template_id: null, params: [], confirm_button: 0, decline_button: 1, ask_statuses: ['processing', 'on-hold', 'pending'], confirmed_wc_status: 'processing', declined_wc_status: 'cancelled', writeback: false, no_reply_hours: 24, thank_you: true, thanks_yes: null, thanks_no: null, tracking_text: null, tracking_days: 4 };
export interface ConfTemplate { id: string; name: string; language: string; body: string; param_count: number; buttons: { type: string; text: string }[] }
export interface ConfRow { id: string; order_ref: string; order_status: string; customer_name: string | null; phone: string; status: string; detail: string | null; asked_at: string; answered_at: string | null; answer_source: string | null; attempts: number; wc_status: string | null; wc_sync: string; wc_error: string | null; tracking_courier: string | null; tracking_number: string | null; tracking_eta: string | null; tracking_sent_at: string | null; window_until: string | null }
const missing = (m?: string | null) => !!m && !/permission denied/i.test(m) && /confirmation_|order_confirmations|buttons|schema cache|does not exist|42P01|PGRST205|42703/i.test(m);

export async function loadConfirmation(projectId: string) {
  const supabase = await createClient();
  const SB = 'enabled,template_id,params,confirm_button,decline_button,ask_statuses,confirmed_wc_status,declined_wc_status,writeback,no_reply_hours,thank_you', SN = ',thanks_yes,thanks_no,tracking_text,tracking_days';
  const CB = 'id,order_id,customer_id,phone,status,detail,asked_at,answered_at,answer_source,attempts,wc_status,wc_sync,wc_error', CN = ',tracking_courier,tracking_number,tracking_eta,tracking_sent_at';
  // Migration 0023 adds the wording and tracking columns. Until it is run the page still works, without them.
  let s = await supabase.from('confirmation_settings').select(SB + SN).eq('project_id', projectId).maybeSingle();
  if (s.error) s = await supabase.from('confirmation_settings').select(SB).eq('project_id', projectId).maybeSingle() as typeof s;
  const [t, c0, wa] = await Promise.all([
    supabase.from('whatsapp_templates').select('id,name,language,body,param_count,buttons').eq('project_id', projectId).eq('status', 'APPROVED').eq('supported', true).order('name'),
    supabase.from('order_confirmations').select(CB + CN).eq('project_id', projectId).order('asked_at', { ascending: false }).limit(200),
    supabase.from('whatsapp_connections').select('status,tx_optin_confirmed').eq('project_id', projectId).maybeSingle()]);
  let c = c0;
  if (c.error) c = await supabase.from('order_confirmations').select(CB).eq('project_id', projectId).order('asked_at', { ascending: false }).limit(200) as typeof c;
  const err = s.error ?? t.error ?? c.error;
  if (err) return { needsMigration: missing(err.message), detail: missing(err.message) ? err.message : null, error: missing(err.message) ? null : err.message, settings: DEFAULT_SETTINGS, templates: [] as ConfTemplate[], rows: [] as ConfRow[], waReady: false, optin: false, counts: {} as Record<string, number> };
  const rows0 = (c.data ?? []) as unknown as { id: string; order_id: string; customer_id: string | null; phone: string; status: string; detail: string | null; asked_at: string; answered_at: string | null; answer_source: string | null; attempts: number; wc_status: string | null; wc_sync: string; wc_error: string | null; tracking_courier?: string | null; tracking_number?: string | null; tracking_eta?: string | null; tracking_sent_at?: string | null }[];
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const [os, cs, ms] = await Promise.all([
    rows0.length ? supabase.from('orders').select('id,order_ref,status').in('id', rows0.map((r) => r.order_id)) : Promise.resolve({ data: [] }),
    rows0.some((r) => r.customer_id) ? supabase.from('customers').select('id,name').in('id', rows0.map((r) => r.customer_id).filter(Boolean) as string[]) : Promise.resolve({ data: [] }),
    rows0.length ? supabase.from('whatsapp_messages').select('phone,occurred_at').eq('project_id', projectId).eq('direction', 'in').gt('occurred_at', since).in('phone', [...new Set(rows0.map((r) => r.phone))]).order('occurred_at', { ascending: false }).limit(500) : Promise.resolve({ data: [] })]);
  const lastIn = new Map<string, string>(); for (const m of (ms.data ?? []) as { phone: string; occurred_at: string }[]) if (!lastIn.has(m.phone)) lastIn.set(m.phone, m.occurred_at);
  const ord = new Map(((os.data ?? []) as { id: string; order_ref: string; status: string }[]).map((o) => [o.id, o])), cus = new Map(((cs.data ?? []) as { id: string; name: string | null }[]).map((x) => [x.id, x.name]));
  const rows: ConfRow[] = rows0.map((r) => ({ id: r.id, order_ref: ord.get(r.order_id)?.order_ref ?? '', order_status: ord.get(r.order_id)?.status ?? '', customer_name: r.customer_id ? cus.get(r.customer_id) ?? null : null, phone: r.phone, status: r.status, detail: r.detail, asked_at: r.asked_at, answered_at: r.answered_at, answer_source: r.answer_source, attempts: r.attempts, wc_status: r.wc_status, wc_sync: r.wc_sync, wc_error: r.wc_error, tracking_courier: r.tracking_courier ?? null, tracking_number: r.tracking_number ?? null, tracking_eta: r.tracking_eta ?? null, tracking_sent_at: r.tracking_sent_at ?? null, window_until: lastIn.has(r.phone) ? new Date(Date.parse(lastIn.get(r.phone)!) + 24 * 3_600_000).toISOString() : null }));
  const counts: Record<string, number> = {}; for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const w = wa.data as { status: string; tx_optin_confirmed: boolean } | null;
  return { needsMigration: false, detail: null as string | null, error: null, settings: ({ ...DEFAULT_SETTINGS, ...((s.data as Partial<ConfSettings> | null) ?? {}) }), templates: (t.data ?? []) as ConfTemplate[], rows, waReady: w?.status === 'connected', optin: !!w?.tx_optin_confirmed, counts };
}
