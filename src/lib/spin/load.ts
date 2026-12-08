import { createClient } from '@/lib/supabase/server';
import { explainWaFailure } from './preview';

export interface SpinSettings { enabled: boolean; secret_set: boolean; delay_minutes: number; max_age_hours: number; template_id: string | null; params: string[]; gift_template_id: string | null; gift_params: string[]; consent_attested: boolean }
export const DEFAULT_SPIN: SpinSettings = { enabled: false, secret_set: false, delay_minutes: 120, max_age_hours: 72, template_id: null, params: [], gift_template_id: null, gift_params: [], consent_attested: false };
export interface SpinTemplate { id: string; name: string; language: string; category: string; body: string; param_count: number }
export interface SpinWin { id: string; phone: string; prize_name: string; kind: string; coupon_code: string | null; expires_at: string | null; won_at: string; remind_at: string; status: string; detail: string | null; reminded_at: string | null; converted_at: string | null; delivery?: { status: string; error: string | null } | null }
const missing = (m?: string | null) => !!m && !/permission denied/i.test(m) && /spin_|schema cache|does not exist|42P01|PGRST205|42703/i.test(m);
const COLS = 'enabled,secret_set,delay_minutes,max_age_hours,template_id,params,gift_template_id,gift_params,consent_attested';

export async function loadSpin(projectId: string) {
  const s = await createClient();
  const [st, t, w, stats, wa] = await Promise.all([
    s.from('spin_settings').select(COLS).eq('project_id', projectId).maybeSingle(),
    s.from('whatsapp_templates').select('id,name,language,category,body,param_count').eq('project_id', projectId).eq('status', 'APPROVED').eq('supported', true).order('name'),
    s.from('spin_wins').select('id,phone,prize_name,kind,coupon_code,expires_at,won_at,remind_at,status,detail,reminded_at,converted_at').eq('project_id', projectId).order('won_at', { ascending: false }).limit(200),
    s.rpc('spin_stats', { p_project: projectId }),
    s.from('whatsapp_connections').select('status').eq('project_id', projectId).maybeSingle()]);
  // What WhatsApp did with each reminder AFTER it was handed over (delivered, read, or refused). Looked up live, so the list never says "Reminded" for a message that failed.
  const winRows = (w.data ?? []) as SpinWin[];
  const recent = winRows.filter((x) => x.status === 'sent').slice(0, 40), keyWin = new Map<string, { id: string; n: number }>();
  for (const x of recent) for (let n = 0; n <= 3; n++) keyWin.set(n === 0 ? `spin:${x.id}` : `spin:${x.id}:${n}`, { id: x.id, n });
  if (recent.length) {
    const ms = await s.from('whatsapp_messages').select('idempotency_key,status,error,error_code').eq('project_id', projectId).in('idempotency_key', [...keyWin.keys()]);
    const best = new Map<string, { n: number; status: string; error: string | null }>();
    for (const m of (ms.data ?? []) as { idempotency_key: string; status: string; error: string | null; error_code: string | null }[]) {
      const k = keyWin.get(m.idempotency_key); if (!k) continue;
      const cur = best.get(k.id); if (!cur || k.n >= cur.n) best.set(k.id, { n: k.n, status: m.status, error: m.status === 'failed' ? explainWaFailure(m.error, m.error_code) : null });
    }
    for (const x of winRows) { const b = best.get(x.id); x.delivery = b ? { status: b.status, error: b.error } : null; }
  }
  const err = st.error ?? t.error ?? w.error;
  const empty = { settings: DEFAULT_SPIN, templates: [] as SpinTemplate[], wins: [] as SpinWin[], stats: {} as Record<string, number>, waReady: false };
  if (err) return { ...empty, needsMigration: missing(err.message), detail: missing(err.message) ? err.message : null, error: missing(err.message) ? null : err.message };
  return { needsMigration: false, detail: null as string | null, error: null as string | null, settings: (st.data as SpinSettings | null) ?? DEFAULT_SPIN, templates: (t.data ?? []) as SpinTemplate[], wins: winRows,
    stats: ((stats.data as Record<string, number> | null) ?? {}), waReady: (wa.data as { status: string } | null)?.status === 'connected' };
}

export interface CustomerWin { id: string; prize_name: string; kind: string; coupon_code: string | null; expires_at: string | null; won_at: string; status: string; detail: string | null; reminded_at: string | null; converted_at: string | null; reset_count: number | null }
/** The wheel prizes one customer has won. Quietly empty when the spin migrations have not been run, so the customer page never breaks. */
export async function loadCustomerSpin(projectId: string, customerId: string): Promise<CustomerWin[]> {
  const s = await createClient();
  const r = await s.from('spin_wins').select('id,prize_name,kind,coupon_code,expires_at,won_at,status,detail,reminded_at,converted_at,reset_count').eq('project_id', projectId).eq('customer_id', customerId).order('won_at', { ascending: false }).limit(50);
  if (!r.error) return (r.data ?? []) as CustomerWin[];
  const r2 = await s.from('spin_wins').select('id,prize_name,kind,coupon_code,expires_at,won_at,status,detail,reminded_at,converted_at').eq('project_id', projectId).eq('customer_id', customerId).order('won_at', { ascending: false }).limit(50);   // before migration 0021
  return r2.error ? [] : ((r2.data ?? []) as CustomerWin[]);
}
