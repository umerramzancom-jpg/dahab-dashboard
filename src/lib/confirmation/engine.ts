// WhatsApp order confirmation for cash-on-delivery orders.
//   1. A new store order (still open, not paid online) gets ONE WhatsApp message with two quick-reply buttons: Confirm / Not confirmed.
//   2. The customer's tap, from the number we asked, moves the order in Andaza (and, if switched on, in WooCommerce).
//   3. No delivery (number not on WhatsApp, blocked) and no reply are recorded, so the owner knows whom to phone.
// Nothing here guesses: free-text replies are never read as answers, and a late tap never changes an order that has already shipped.
import type { SupabaseClient } from '@supabase/supabase-js';
import { orderSummary } from '../email/transactional.ts';
import { processQueue as waProcess, type WaDeps } from '../whatsapp/service.ts';
import { ServiceError } from '../integrations/service-errors.ts';
import { WooError } from '../integrations/woo-client.ts';

export interface WooWriter { updateOrderStatus(id: number, status: string, note?: string): Promise<{ status: string }>; touchOrder(id: number): Promise<void> }
export interface ConfDeps { admin: SupabaseClient; wa: WaDeps; woo: (integrationId: string) => Promise<WooWriter>; now?: () => Date }
const nowOf = (d: ConfDeps) => (d.now ?? (() => new Date()))();
const bad = (m: string, status = 400) => new ServiceError('invalid_input', m, status);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9_-]{1,40}$/;
export const ASK_WINDOW_MS = 48 * 3_600_000;
export const THANKS_CONFIRMED = 'Thank you! Your order is confirmed and will be on its way soon.';
export const THANKS_DECLINED = 'Understood. Your order has been cancelled. You are welcome to order again any time.';

export interface Settings { enabled: boolean; template_id: string | null; params: string[]; confirm_button: number; decline_button: number; ask_statuses: string[]; confirmed_wc_status: string; declined_wc_status: string; writeback: boolean; no_reply_hours: number; thank_you: boolean }
const SETTINGS_COLS = 'enabled,template_id,params,confirm_button,decline_button,ask_statuses,confirmed_wc_status,declined_wc_status,writeback,no_reply_hours,thank_you';

/** A button tap's payload: cf:<question id>:y|n|x. Anything else is not ours. */
export function parsePayload(p: string | null | undefined): { id: string; answer: 'yes' | 'no' | 'other' } | null {
  const m = /^cf:([0-9a-f-]{36}):([ynx])$/i.exec(String(p ?? '')); if (!m || !UUID.test(m[1])) return null;
  return { id: m[1].toLowerCase(), answer: m[2].toLowerCase() === 'y' ? 'yes' : m[2].toLowerCase() === 'n' ? 'no' : 'other' };
}

async function loadSettings(d: ConfDeps, projectId: string): Promise<Settings | null> {
  const { data } = await d.admin.from('confirmation_settings').select(SETTINGS_COLS).eq('project_id', projectId).maybeSingle();
  return (data as Settings | null) ?? null;
}

/** Called for every store order webhook. Never throws: a WhatsApp problem must not fail the order. */
export async function startConfirmation(d: ConfDeps, projectId: string, order: Record<string, unknown>, currency: string): Promise<{ started: boolean; reason?: string }> {
  try {
    const s = await loadSettings(d, projectId);
    if (!s?.enabled || !s.template_id) return { started: false, reason: 'off' };
    const { data: proj } = await d.admin.from('projects').select('name').eq('id', projectId).maybeSingle();
    const sum = orderSummary(order, { storeName: String((proj as { name?: string } | null)?.name ?? 'Our store'), currency, cartUrl: '' });
    if (!sum) return { started: false, reason: 'invalid' };
    if (!s.ask_statuses.includes(sum.status)) return { started: false, reason: 'status' };
    if (order.date_paid_gmt) return { started: false, reason: 'paid_online' };
    if (sum.createdMs === null || nowOf(d).getTime() - sum.createdMs > ASK_WINDOW_MS) return { started: false, reason: 'old' };
    const { data: o } = await d.admin.from('orders').select('id,customer_id,status').eq('project_id', projectId).eq('external_id', sum.id).maybeSingle();
    const row = o as { id: string; customer_id: string | null; status: string } | null;
    if (!row || !row.customer_id) return { started: false, reason: 'no_customer' };
    if (!['pending', 'confirmed'].includes(row.status)) return { started: false, reason: 'order_moved_on' };
    const { data: st } = await d.admin.rpc('confirmation_start', { p_project: projectId, p_order: row.id, p_customer: row.customer_id });
    const r = st as { id: string | null; reason: string | null } | null;
    if (!r?.id) return { started: false, reason: r?.reason ?? 'duplicate' };
    return await queueAsk(d, projectId, s, r.id, row.id, row.customer_id, `confirm:${row.id}`, sum.vars);
  } catch (e) { console.error('[confirmation] start failed:', (e as Error).message); return { started: false, reason: 'error' }; }
}

async function queueAsk(d: ConfDeps, projectId: string, s: Settings, confirmationId: string, orderId: string, customerId: string, key: string, vars: Record<string, string>) {
  const { data, error } = await d.admin.rpc('wa_queue_automation', { p_project: projectId, p_customer: customerId, p_template: s.template_id, p_kind: 'transactional', p_key: key, p_vars: { ...vars, _params: s.params, _confirm: confirmationId }, p_automation: null });
  if (error) throw new Error(error.message);
  const q = data as { queued: boolean; skip_reason: string | null };
  if (q.queued) await waProcess(d.wa, projectId, { kind: 'transactional', limit: 5, deadline: nowOf(d).getTime() + 10_000 });
  void orderId;
  return { started: q.queued, reason: q.skip_reason ?? undefined };
}

/** Writes the answer's status to WooCommerce. Safe to repeat: it only acts while the question's sync is pending or failed. */
export async function writeback(d: ConfDeps, confirmationId: string): Promise<{ ok: boolean; error?: string }> {
  const { data } = await d.admin.from('order_confirmations').select('id,order_id,status,wc_status,wc_sync').eq('id', confirmationId).maybeSingle();
  const c = data as { id: string; order_id: string; status: string; wc_status: string | null; wc_sync: string } | null;
  if (!c || !c.wc_status || !['pending', 'failed'].includes(c.wc_sync)) return { ok: c?.wc_sync === 'done' };
  const { data: o } = await d.admin.from('orders').select('external_id,integration_id').eq('id', c.order_id).maybeSingle();
  const ord = o as { external_id: string | null; integration_id: string | null } | null;
  const fail = async (msg: string) => { await d.admin.rpc('confirmation_wc_result', { p_id: c.id, p_ok: false, p_error: msg }); return { ok: false, error: msg }; };
  const wid = Number(ord?.external_id);
  if (!ord?.integration_id || !Number.isInteger(wid) || wid <= 0) return fail('This order did not come from the connected store.');
  try {
    const woo = await d.woo(ord.integration_id);
    await woo.updateOrderStatus(wid, c.wc_status, c.status === 'confirmed' ? 'Andaza: the customer confirmed this order on WhatsApp.' : 'Andaza: the customer declined this order on WhatsApp.');
    await d.admin.rpc('confirmation_wc_result', { p_id: c.id, p_ok: true, p_error: null });
    return { ok: true };
  } catch (e) { return fail(e instanceof WooError ? e.message : 'WooCommerce could not be updated. It will be tried again.'); }
}

export type AnswerResult = { changed: boolean; reason?: string; status?: string; order_status?: string; note?: string | null; writeback?: boolean };
/** A customer's tap (source whatsapp, phone checked) or the owner's manual choice (source manual). */
export async function answerConfirmation(d: ConfDeps, v: { id: string; answer: 'yes' | 'no'; source: 'whatsapp' | 'manual'; phone?: string | null }): Promise<AnswerResult> {
  if (!UUID.test(v.id)) return { changed: false, reason: 'not_found' };
  const { data: c } = await d.admin.from('order_confirmations').select('project_id,customer_id').eq('id', v.id).maybeSingle();
  const row = c as { project_id: string; customer_id: string | null } | null; if (!row) return { changed: false, reason: 'not_found' };
  const s = await loadSettings(d, row.project_id);
  const wc = v.answer === 'yes' ? s?.confirmed_wc_status ?? 'processing' : s?.declined_wc_status ?? 'cancelled';
  const { data, error } = await d.admin.rpc('confirmation_answer', { p_id: v.id, p_answer: v.answer, p_source: v.source, p_phone: v.phone ?? null, p_writeback: !!s?.writeback, p_wc_status: wc });
  if (error) throw new Error(error.message);
  const r = data as AnswerResult;
  if (!r.changed) return r;
  if (r.writeback) await writeback(d, v.id);
  if (v.source === 'whatsapp' && s?.thank_you && row.customer_id && !r.note) {
    try {
      const { error: qe } = await d.admin.rpc('wa_queue_reply', { p_project: row.project_id, p_customer: row.customer_id, p_body: v.answer === 'yes' ? THANKS_CONFIRMED : THANKS_DECLINED, p_key: `ack:${v.id}` });
      if (!qe) await waProcess(d.wa, row.project_id, { kind: 'service', limit: 5, deadline: nowOf(d).getTime() + 10_000 });
    } catch { /* the thank-you is a courtesy: the order is already updated */ }
  }
  return r;
}

/** Button taps found in one WhatsApp webhook. An error is thrown so Meta retries; every step is safe to repeat. */
export async function handleTaps(d: ConfDeps, taps: { phone: string; payload: string }[]) {
  let handled = 0;
  for (const t of taps) {
    const p = parsePayload(t.payload); if (!p || p.answer === 'other') continue;
    const r = await answerConfirmation(d, { id: p.id, answer: p.answer, source: 'whatsapp', phone: t.phone });
    if (r.changed) handled++;
  }
  return { handled };
}

/** Cron: marks undelivered and unanswered questions, and retries WooCommerce updates that failed. */
export async function runConfirmationSweep(d: ConfDeps, deadline: number) {
  const { data } = await d.admin.rpc('confirmation_sweep', { p_project: null });
  const out = { sweep: data as Record<string, number> | null, retried: 0 };
  const { data: due } = await d.admin.from('order_confirmations').select('id,wc_sync,wc_attempts,updated_at').in('wc_sync', ['pending', 'failed']).limit(25);
  for (const c of (due ?? []) as { id: string; wc_sync: string; wc_attempts: number; updated_at: string }[]) {
    if (Date.now() > deadline) break;
    if (c.wc_attempts >= 5) continue;
    if (c.wc_sync === 'failed' && nowOf(d).getTime() - Date.parse(c.updated_at) < 5 * 60_000 * Math.max(1, c.wc_attempts)) continue;
    await writeback(d, c.id); out.retried++;
  }
  return out;
}

// ---------------------------------------------------------------- owner actions
export interface OwnerDeps extends ConfDeps { }
async function ownProject(d: ConfDeps, userId: string, projectId: string) {
  const { data } = await d.admin.from('projects').select('id').eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Project not found', 404);
}
async function ownConfirmation(d: ConfDeps, userId: string, id: string) {
  if (!UUID.test(id)) throw new ServiceError('not_found', 'Not found', 404);
  const { data } = await d.admin.from('order_confirmations').select('id,project_id,status,wc_sync').eq('id', id).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Not found', 404);
  return data as { id: string; project_id: string; status: string; wc_sync: string };
}

export async function saveSettings(d: ConfDeps, userId: string, v: Record<string, unknown>) {
  const projectId = String(v.projectId ?? ''); await ownProject(d, userId, projectId);
  const enabled = v.enabled === true, writeback = v.writeback === true, thank_you = v.thank_you !== false;
  const hours = Number(v.no_reply_hours ?? 24); if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw bad('Wait between 1 and 168 hours before marking an order as unanswered.');
  const statuses = (Array.isArray(v.ask_statuses) ? v.ask_statuses : []).map((x) => String(x).trim().toLowerCase().replace(/^wc-/, '')).filter(Boolean);
  if (!statuses.length || statuses.length > 12 || statuses.some((x) => !SLUG.test(x))) throw bad('Choose the store order statuses that should trigger the question, for example processing and on-hold.');
  const okS = String(v.confirmed_wc_status ?? 'processing').trim().toLowerCase().replace(/^wc-/, ''), noS = String(v.declined_wc_status ?? 'cancelled').trim().toLowerCase().replace(/^wc-/, '');
  if (!SLUG.test(okS) || !SLUG.test(noS)) throw bad('The WooCommerce statuses must be status names such as processing or cancelled.');
  const cb = Number(v.confirm_button ?? 0), db = Number(v.decline_button ?? 1);
  if (![0, 1, 2].includes(cb) || ![0, 1, 2].includes(db) || cb === db) throw bad('Choose two different buttons for Confirm and Not confirmed.');
  const templateId = v.template_id ? String(v.template_id) : null;
  let params: string[] = (Array.isArray(v.params) ? v.params : []).map((x) => String(x ?? '').slice(0, 200));
  if (enabled || templateId) {
    if (!templateId || !UUID.test(templateId)) throw bad('Choose the approved template that carries the Confirm and Not confirmed buttons.');
    const { data: t } = await d.admin.from('whatsapp_templates').select('id,status,supported,param_count,buttons').eq('id', templateId).eq('project_id', projectId).maybeSingle();
    const tp = t as { id: string; status: string; supported: boolean; param_count: number; buttons: { type: string; text: string }[] } | null;
    if (!tp) throw bad('That template was not found. Press Sync templates in WA templates first.');
    if (tp.status !== 'APPROVED' || !tp.supported) throw bad('That template is not approved yet, or cannot be sent from Andaza.');
    const qr = (i: number) => tp.buttons?.[i]?.type === 'QUICK_REPLY';
    if (!qr(cb) || !qr(db)) throw bad('That template needs two quick-reply buttons (Confirm and Not confirmed). Create it in WhatsApp Manager, wait for approval, then sync templates.');
    if (params.length !== tp.param_count) params = Array.from({ length: tp.param_count }, (_, i) => params[i] ?? '');
    if (enabled && params.some((p) => !p.trim())) throw bad('Fill every template variable (for example {{customer_name}} and {{order_id}}).');
  }
  if (enabled) {
    const { data: c } = await d.admin.from('whatsapp_connections').select('status,tx_optin_confirmed').eq('project_id', projectId).maybeSingle();
    const w = c as { status: string; tx_optin_confirmed: boolean } | null;
    if (w?.status !== 'connected') throw bad('Connect WhatsApp first (WhatsApp settings).');
    if (!w.tx_optin_confirmed) throw bad('Confirm in WhatsApp settings that your customers agreed to receive order updates on WhatsApp (checkout notice or consent), then switch this on.');
  }
  const { error } = await d.admin.from('confirmation_settings').upsert({ project_id: projectId, user_id: userId, enabled, template_id: templateId, params, confirm_button: cb, decline_button: db, ask_statuses: statuses, confirmed_wc_status: okS, declined_wc_status: noS, writeback, no_reply_hours: hours, thank_you }, { onConflict: 'project_id' });
  if (error) throw new ServiceError('internal', 'Could not save the settings', 500);
  return { saved: true };
}

export async function manualAnswer(d: ConfDeps, userId: string, v: { id: string; answer: unknown }) {
  const c = await ownConfirmation(d, userId, v.id); if (v.answer !== 'yes' && v.answer !== 'no') throw bad('Choose confirm or decline.');
  const r = await answerConfirmation(d, { id: c.id, answer: v.answer, source: 'manual' });
  if (!r.changed) throw bad(r.reason === 'already_confirmed' || r.reason === 'already_declined' ? 'This order already has an answer.' : 'This question can no longer be answered.', 409);
  return r;
}
export async function retryWriteback(d: ConfDeps, userId: string, v: { id: string }) {
  const c = await ownConfirmation(d, userId, v.id); if (!['pending', 'failed'].includes(c.wc_sync)) throw bad('Nothing to retry.', 409);
  const r = await writeback(d, c.id); if (!r.ok) throw bad(r.error ?? 'WooCommerce could not be updated.', 502);
  return { synced: true };
}
export async function reask(d: ConfDeps, userId: string, v: { id: string }) {
  const c = await ownConfirmation(d, userId, v.id);
  const s = await loadSettings(d, c.project_id); if (!s?.template_id) throw bad('Choose the confirmation template first.');
  const { data } = await d.admin.rpc('confirmation_reask', { p_id: c.id });
  const r = data as { ok: boolean; key: string; order_id: string; customer_id: string | null } | null;
  if (!r?.ok || !r.customer_id) throw bad('This question cannot be asked again.', 409);
  const { data: o } = await d.admin.from('orders').select('order_ref').eq('id', r.order_id).maybeSingle();
  const q = await queueAsk(d, c.project_id, s, c.id, r.order_id, r.customer_id, r.key, { order_id: String((o as { order_ref?: string } | null)?.order_ref ?? '').replace(/^#/, ''), customer_name: 'there' });
  return { asked: q.started, reason: q.reason ?? null };
}
/** Checks the store keys may edit orders by saving one order with no changes. A read-only key is refused. */
export async function testWriteAccess(d: ConfDeps, userId: string, v: { projectId: string }) {
  await ownProject(d, userId, v.projectId);
  const { data } = await d.admin.from('orders').select('external_id,integration_id,status').eq('project_id', v.projectId).eq('source', 'woocommerce').not('external_id', 'is', null).limit(1);
  const o = ((data ?? []) as { external_id: string; integration_id: string }[])[0];
  if (!o) throw bad('No store orders yet to test with. Place or sync an order first.');
  try { await (await d.woo(o.integration_id)).touchOrder(Number(o.external_id)); }
  catch (e) { if (e instanceof WooError && e.kind === 'forbidden') throw bad(e.message); throw bad(e instanceof WooError ? e.message : 'Could not reach the store.', 502); }
  return { writable: true };
}
