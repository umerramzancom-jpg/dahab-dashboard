// Spin and win reminders. The store's wheel plugin tells Andaza when a visitor wins (a signed webhook). If the winner has not ordered after the delay
// the owner chose, ONE WhatsApp reminder with their prize goes out. Nothing here talks to Meta directly: it queues through the same checked WhatsApp queue
// as every other message (consent, opt-out and template rules all still apply).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizePhone } from '../crm/identity.ts';
import { decryptJson, encryptJson, type KeyRing } from '../integrations/crypto.ts';
import { fmtDate } from './preview.ts';
import { ServiceError } from '../integrations/service-errors.ts';
import { processQueue as waProcess, type WaDeps } from '../whatsapp/service.ts';

export interface SpinDeps { admin: SupabaseClient; wa: WaDeps; keys: KeyRing; now?: () => Date }
const nowOf = (d: { now?: () => Date }) => (d.now ?? (() => new Date()))();
const bad = (m: string, status = 400) => new ServiceError('invalid_input', m, status);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const aad = (projectId: string) => `spin:${projectId}`;
export const MAX_SKEW_MS = 10 * 60_000;
export const MAX_BODY = 20_000;

export interface Reply { status: number; body: Record<string, unknown> }
export interface Win { event: 'prize_won'; spin_id: string; phone: string; prize_name: string; kind: 'discount' | 'shipping' | 'gift'; prize_value: number | null; coupon_code: string | null; expires_at: string | null; shop_url: string | null; won_at: string | null }

/** The message is signed: HMAC-SHA256 over "<timestamp>.<body>" with the project's secret, and the timestamp must be recent so a copied message cannot be replayed later. */
export function verifySpinSignature(raw: string, timestamp: string | null, signature: string | null, secret: string, nowMs: number): boolean {
  if (!timestamp || !signature || !/^\d{9,12}$/.test(timestamp)) return false;
  if (Math.abs(nowMs - Number(timestamp) * 1000) > MAX_SKEW_MS) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(signature.trim()); if (!m) return false;
  const want = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest(), got = Buffer.from(m[1], 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}
const isoOrNull = (v: unknown): string | null => { if (typeof v !== 'string' || !v) return null; const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export function kindOf(type: string, gift: boolean): Win['kind'] { return gift || type === 'bogo' ? 'gift' : type === 'free_shipping' ? 'shipping' : 'discount'; }

/** Checks the plugin's message. Returns null for anything that is not a usable prize. */
export function parseWin(o: unknown): Win | null {
  if (!o || typeof o !== 'object') return null; const b = o as Record<string, unknown>;
  if (b.event !== 'prize_won') return null;
  const id = text(b.spin_id, 64), phone = normalizePhone(b.phone), p = (b.prize && typeof b.prize === 'object' ? b.prize : {}) as Record<string, unknown>, name = text(p.name, 191);
  if (!id || !phone || !name) return null;
  const value = Number(p.value); const shop = text(b.shop_url, 300);
  return { event: 'prize_won', spin_id: id, phone, prize_name: name, kind: kindOf(text(p.type, 30), p.gift === true), prize_value: Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null,
    coupon_code: text(b.coupon_code, 64) || null, expires_at: isoOrNull(b.expires_at), shop_url: /^https:\/\//i.test(shop) ? shop : null, won_at: isoOrNull(b.won_at) };
}

/** POST /api/webhooks/spin/<project id>. Public, but every message must carry a valid signature. Refusals never say why. */
export async function handleSpinWebhook(d: SpinDeps, projectId: string, raw: string, h: { timestamp: string | null; signature: string | null }): Promise<Reply> {
  if (!UUID.test(projectId)) return { status: 404, body: { ok: false } };
  const { data: s } = await d.admin.from('spin_settings').select('project_id,secret_enc,enabled').eq('project_id', projectId).maybeSingle();
  const row = s as { secret_enc: string | null; enabled: boolean } | null;
  if (!row?.secret_enc) return { status: 404, body: { ok: false } };
  let secret: string; try { secret = decryptJson<{ secret: string }>(row.secret_enc, d.keys, aad(projectId)).value.secret; } catch { return { status: 500, body: { ok: false, error: 'secret_unreadable' } }; }
  if (!verifySpinSignature(raw, h.timestamp, h.signature, secret, nowOf(d).getTime())) return { status: 401, body: { ok: false } };
  const { data: ok } = await d.admin.rpc('rate_limit_hit', { p_key: `spin:${projectId}`, p_limit: 300, p_window_seconds: 60 });
  if (!ok) return { status: 429, body: { ok: false } };
  let json: unknown; try { json = JSON.parse(raw); } catch { return { status: 400, body: { ok: false } }; }
  if ((json as { event?: unknown } | null)?.event === 'ping') return { status: 200, body: { ok: true, ping: true, enabled: row.enabled } };
  // The plugin calls back exactly when a reminder is due, so it goes out on time without depending on a scheduler here. Only this project's own due reminders run.
  if ((json as { event?: unknown } | null)?.event === 'tick') { const r = await runSpinCron(d, Date.now() + 25_000, projectId); return { status: 200, body: { ok: true, tick: true, ...r } }; }
  const w = parseWin(json); if (!w) return { status: 422, body: { ok: false, error: 'invalid_win' } };
  const { data, error } = await d.admin.rpc('spin_record', { p_project: projectId, p_external: w.spin_id, p_phone: w.phone, p_prize_name: w.prize_name, p_kind: w.kind, p_prize_value: w.prize_value, p_coupon: w.coupon_code, p_expires: w.expires_at, p_shop_url: w.shop_url, p_won_at: w.won_at });
  if (error) { console.error('[spin] record failed:', error.message); return { status: 500, body: { ok: false } }; }          // the plugin retries on 5xx
  const r = data as { recorded: boolean; id?: string; reason?: string; status?: string };
  // Tell the plugin when the reminder is due so it can call back at that moment.
  let remindAt: string | null = null;
  if (r.recorded && r.id && r.status === 'waiting') { const { data: wr } = await d.admin.from('spin_wins').select('remind_at').eq('id', r.id).maybeSingle(); remindAt = (wr as { remind_at?: string } | null)?.remind_at ?? null; }
  return { status: 200, body: { ok: true, recorded: r.recorded, ...(r.reason ? { reason: r.reason } : {}), ...(remindAt ? { remind_at: remindAt } : {}) } };
}

/** A store order arrived: the person's open wins stop waiting (or count as recovered). Never throws. */
export async function spinOrderPlaced(admin: SupabaseClient, projectId: string, orderExternalId: string): Promise<void> {
  try { await admin.rpc('spin_order_placed', { p_project: projectId, p_order_external_id: orderExternalId }); } catch (e) { console.error('[spin] order link failed:', (e as Error).message); }
}

export { fmtDate } from './preview.ts';
const SKIP_TEXT: Record<string, string> = { no_consent: 'No permission to send promotions to this number.', consent_withdrawn: 'This person opted out of WhatsApp messages.', unknown_customer: 'The customer could not be found.', no_phone: 'No phone number.' };

/** Sends the reminders that are due. Safe to run often and from several places: each win moves out of "waiting" exactly once, and the message key makes a repeat a no-op. */
export async function runSpinCron(d: SpinDeps, deadline: number, projectId?: string): Promise<{ sent: number; closed: number; failed: number }> {
  const out = { sent: 0, closed: 0, failed: 0 };
  let q = d.admin.from('spin_wins').select('id,project_id').eq('status', 'waiting').lte('remind_at', nowOf(d).toISOString());
  if (projectId) q = q.eq('project_id', projectId);
  const { data: due } = await q.order('remind_at').limit(40);
  const touched = new Set<string>();
  for (const w of (due ?? []) as { id: string; project_id: string }[]) {
    if (Date.now() > deadline) break;
    const r = await remindOne(d, w.id); if (r === 'sent') { out.sent++; touched.add(w.project_id); } else if (r === 'closed') out.closed++; else if (r === 'failed') out.failed++;
  }
  for (const p of touched) await waProcess(d.wa, p, { kind: 'promotional', limit: 20, deadline: Math.min(deadline, Date.now() + 10_000) }).catch((e: Error) => console.error('[spin] queue run failed:', e.message));
  return out;
}

async function remindOne(d: SpinDeps, id: string): Promise<'sent' | 'closed' | 'failed' | 'none'> {
  const { data, error } = await d.admin.rpc('spin_prepare', { p_id: id });
  if (error) { console.error('[spin] prepare failed:', error.message); return 'none'; }
  const p = data as { action: string; project_id: string; customer_id: string; template_id: string; params: string[]; customer_name: string | null; prize_name: string; coupon_code: string | null; expires_at: string | null; shop_url: string | null; reset_count?: number };
  if (p.action === 'converted' || p.action === 'expired') return 'closed';
  if (p.action === 'failed') return 'failed';
  if (p.action !== 'send') return 'none';
  // One reminder per person: if this number was already reminded for another win in the last 24 hours, do not send a second message.
  const { data: me } = await d.admin.from('spin_wins').select('phone').eq('id', id).maybeSingle();
  if (me) {
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data: dup } = await d.admin.from('spin_wins').select('id').eq('project_id', p.project_id).eq('phone', (me as { phone: string }).phone).neq('id', id).in('status', ['sent', 'recovered']).gte('reminded_at', since).limit(1);
    if (dup && dup.length) { await d.admin.rpc('spin_mark', { p_id: id, p_status: 'skipped', p_detail: 'This number was already reminded about another win in the last 24 hours.' }); return 'closed'; }
  }
  const { data: proj } = await d.admin.from('projects').select('name,timezone').eq('id', p.project_id).maybeSingle();
  const pr = (proj as { name: string; timezone: string } | null) ?? { name: '', timezone: 'Asia/Karachi' };
  const vars = { customer_name: p.customer_name?.trim() || 'there', prize: p.prize_name, coupon_code: p.coupon_code ?? '', expires: fmtDate(p.expires_at, pr.timezone), shop_url: p.shop_url ?? '', store_name: pr.name };
  const { data: q, error: qe } = await d.admin.rpc('wa_queue_automation', { p_project: p.project_id, p_customer: p.customer_id, p_template: p.template_id, p_kind: 'promotional', p_key: p.reset_count ? `spin:${id}:${p.reset_count}` : `spin:${id}`, p_vars: { ...vars, _params: p.params }, p_automation: null });
  if (qe) { await d.admin.rpc('spin_mark', { p_id: id, p_status: 'failed', p_detail: 'The reminder could not be queued.' }); return 'failed'; }
  const r = q as { queued: boolean; skip_reason: string | null; duplicate: boolean };
  if (r.queued || r.duplicate) { await d.admin.rpc('spin_mark', { p_id: id, p_status: 'sent', p_detail: 'Reminder queued.' }); return 'sent'; }
  await d.admin.rpc('spin_mark', { p_id: id, p_status: 'skipped', p_detail: SKIP_TEXT[r.skip_reason ?? ''] ?? 'The reminder was not allowed.' });
  return 'closed';
}

// ---- owner actions
async function ownProject(d: { admin: SupabaseClient }, userId: string, projectId: string) {
  if (!UUID.test(projectId)) throw new ServiceError('not_found', 'Project not found', 404);
  const { data } = await d.admin.from('projects').select('id').eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Project not found', 404);
}

/** Makes (or replaces) the secret the plugin signs with. It is shown ONCE; only an encrypted copy is kept. */
export async function createSecret(d: SpinDeps, userId: string, v: { projectId: string }): Promise<{ secret: string }> {
  await ownProject(d, userId, v.projectId);
  const secret = `spin_${randomBytes(30).toString('base64url')}`;
  const { error } = await d.admin.from('spin_settings').upsert({ project_id: v.projectId, user_id: userId, secret_enc: encryptJson({ secret }, d.keys.current, aad(v.projectId)), secret_set: true }, { onConflict: 'project_id' });
  if (error) throw new ServiceError('internal', 'Could not create the secret', 500);
  return { secret };
}

export async function saveSettings(d: SpinDeps, userId: string, v: Record<string, unknown>) {
  const projectId = String(v.projectId ?? ''); await ownProject(d, userId, projectId);
  const enabled = v.enabled === true, attested = v.consent_attested === true;
  const delay = Number(v.delay_minutes ?? 120); if (!Number.isInteger(delay) || delay < 5 || delay > 2880) throw bad('Send the reminder between 5 minutes and 2 days after the win.');
  const age = Number(v.max_age_hours ?? 72); if (!Number.isInteger(age) || age < 1 || age > 720) throw bad('Stop reminding after between 1 and 720 hours.');
  const check = async (idRaw: unknown, paramsRaw: unknown, label: string, required: boolean) => {
    const id = idRaw ? String(idRaw) : null; let params = (Array.isArray(paramsRaw) ? paramsRaw : []).map((x) => String(x ?? '').slice(0, 200));
    if (!id) { if (required && enabled) throw bad(`Choose the ${label} template.`); return { id: null as string | null, params: [] as string[] }; }
    if (!UUID.test(id)) throw bad(`Choose the ${label} template.`);
    const { data: t } = await d.admin.from('whatsapp_templates').select('id,status,supported,param_count').eq('id', id).eq('project_id', projectId).maybeSingle();
    const tp = t as { status: string; supported: boolean; param_count: number } | null;
    if (!tp) throw bad('That template was not found. Press Sync templates in WA templates first.');
    if (tp.status !== 'APPROVED' || !tp.supported) throw bad('That template is not approved yet, or cannot be sent from Andaza.');
    if (params.length !== tp.param_count) params = Array.from({ length: tp.param_count }, (_, i) => params[i] ?? '');
    if (enabled && params.some((p) => !p.trim())) throw bad(`Fill every variable of the ${label} template (for example {{customer_name}}, {{prize}}, {{coupon_code}}).`);
    return { id, params };
  };
  const main = await check(v.template_id, v.params, 'reminder', true), gift = await check(v.gift_template_id, v.gift_params, 'gift reminder', false);
  if (enabled) {
    const { data: s } = await d.admin.from('spin_settings').select('secret_set').eq('project_id', projectId).maybeSingle();
    if (!(s as { secret_set: boolean } | null)?.secret_set) throw bad('Create the secret first, and paste it into the plugin, then switch this on.');
    const { data: c } = await d.admin.from('whatsapp_connections').select('status').eq('project_id', projectId).maybeSingle();
    if ((c as { status: string } | null)?.status !== 'connected') throw bad('Connect WhatsApp first (WhatsApp settings).');
  }
  const { error } = await d.admin.from('spin_settings').upsert({ project_id: projectId, user_id: userId, enabled, delay_minutes: delay, max_age_hours: age, template_id: main.id, params: main.params, gift_template_id: gift.id, gift_params: gift.params, consent_attested: attested }, { onConflict: 'project_id' });
  if (error) throw new ServiceError('internal', 'Could not save the settings', 500);
  return { saved: true };
}

async function ownWin(d: SpinDeps, userId: string, id: string) {
  if (!UUID.test(id)) throw new ServiceError('not_found', 'Not found', 404);
  const { data } = await d.admin.from('spin_wins').select('id,project_id,status').eq('id', id).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Not found', 404);
  return data as { id: string; project_id: string; status: string };
}
/** "Send now": the owner does not want to wait for the delay. Still goes through every check. */
export async function sendNow(d: SpinDeps, userId: string, v: { id: string }) {
  const w = await ownWin(d, userId, v.id); if (w.status !== 'waiting') throw bad('This win has already been handled.', 409);
  await d.admin.from('spin_wins').update({ remind_at: nowOf(d).toISOString() }).eq('id', w.id).eq('status', 'waiting');
  const r = await remindOne(d, w.id);
  if (r === 'sent') await waProcess(d.wa, w.project_id, { kind: 'promotional', limit: 5, deadline: Date.now() + 10_000 });
  const { data } = await d.admin.from('spin_wins').select('status,detail').eq('id', w.id).maybeSingle();
  return { result: r, ...(data as { status: string; detail: string | null }) };
}
export async function skipWin(d: SpinDeps, userId: string, v: { id: string }) {
  const w = await ownWin(d, userId, v.id); if (w.status !== 'waiting') throw bad('This win has already been handled.', 409);
  await d.admin.rpc('spin_mark', { p_id: w.id, p_status: 'skipped', p_detail: 'Skipped by you.' });
  return { skipped: true };
}

/** "Reset": put a win back to waiting so its reminder is sent again. The owner may correct the code or the expiry (for example after making a new coupon in the store). Limits live in the database. */
export async function resetWin(d: SpinDeps, userId: string, v: { id: string; coupon_code?: unknown; expires_at?: unknown; set_expires?: unknown; send_now?: unknown }) {
  const w = await ownWin(d, userId, v.id);
  if (w.status === 'converted' || w.status === 'recovered') throw bad('This person already ordered, so there is nothing to remind them about.', 409);
  const code = typeof v.coupon_code === 'string' ? v.coupon_code.trim().slice(0, 64) : '';
  if (code && !/^[A-Za-z0-9 _.\-]{2,64}$/.test(code)) throw bad('A code can use letters, numbers, spaces, dots, dashes and underscores.');
  const setExp = v.set_expires === true; let exp: string | null = null;
  if (setExp && v.expires_at) { const t = Date.parse(String(v.expires_at)); if (!Number.isFinite(t)) throw bad('That expiry date is not valid.'); if (t <= nowOf(d).getTime()) throw bad('The expiry must be in the future.'); exp = new Date(t).toISOString(); }
  const { data, error } = await d.admin.rpc('spin_reset', { p_id: w.id, p_user: userId, p_coupon: code || null, p_expires: exp, p_set_expires: setExp, p_delay_minutes: w.status === 'waiting' && v.send_now === false ? null : 0 });
  if (error) throw /spin_reset|schema cache|does not exist|42883|PGRST202/i.test(error.message ?? '') ? bad('Run migration 0021_spin_reset.sql in the Supabase SQL editor, run notify pgrst, \'reload schema\';, then try again.', 409) : new ServiceError('internal', 'Could not reset this win', 500);
  const r = data as { ok: boolean; reason?: string };
  if (!r.ok) throw bad(r.reason === 'limit' ? 'This win has already been reset 3 times. Contact the customer directly.' : r.reason === 'ordered' ? 'This person already ordered.' : 'Not found.', r.reason === 'not_found' ? 404 : 409);
  if (v.send_now === false) return { reset: true, status: 'waiting' as string, detail: 'Reset. The reminder goes out at the next check.' as string | null };
  await d.admin.from('spin_wins').update({ remind_at: nowOf(d).toISOString() }).eq('id', w.id).eq('status', 'waiting');
  const out = await remindOne(d, w.id);
  if (out === 'sent') await waProcess(d.wa, w.project_id, { kind: 'promotional', limit: 5, deadline: Date.now() + 10_000 });
  const { data: row } = await d.admin.from('spin_wins').select('status,detail').eq('id', w.id).maybeSingle();
  return { reset: true, ...(row as { status: string; detail: string | null }) };
}
