// WhatsApp operations (framework free; src/lib/server/whatsapp.ts binds the real database, keys and audience loader).
// Safety rules that live here: credentials are encrypted and never returned; every send is idempotent; templates must be approved by WhatsApp; webhooks are signed.
// Rules that live in the database (and are re-checked when each message is claimed): consent, opt-out, the 24-hour window.
import { storeHosts } from '../attribution/hosts.ts';
import { tagText, type Tag } from '../attribution/utm.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizePhone } from '../crm/identity.ts';
import { aadFor, decryptJson, encryptJson, type KeyRing } from '../integrations/crypto.ts';
import { ServiceError } from '../integrations/service-errors.ts';
import { renderText, unknownVariables, PREVIEW_VARS } from '../email/render.ts';
import { TX_EVENTS, txEventsFor } from '../email/transactional.ts';
import { cleanParam, describeTemplate, fillBody, metaProvider, type MetaCreds, type WaProvider } from './provider.ts';
import { parseMetaPayload, verifyHandshake, verifyMetaSignature } from './webhook.ts';

export interface WaDeps { admin: SupabaseClient; keys: KeyRing; baseUrl: string; audience: (projectId: string, key: string) => Promise<string[]>; now?: () => Date; provider?: (c: MetaCreds) => WaProvider }
interface Conn { id: string; user_id: string; project_id: string; waba_id: string | null; phone_number_id: string | null; access_token_enc: string | null; app_secret_enc: string | null; verify_token_enc: string | null; tx_optin_confirmed: boolean; status: string }
interface Tpl { id: string; name: string; language: string; category: string; status: string; body: string; param_count: number; supported: boolean }
const tokAad = (id: string) => aadFor(`wa-token:${id}`), secAad = (id: string) => aadFor(`wa-secret:${id}`), verAad = (id: string) => aadFor(`wa-verify:${id}`);
const nowOf = (d: WaDeps) => (d.now ?? (() => new Date()))();
const bad = (m: string, status = 400) => new ServiceError('invalid_input', m, status);
const ID = /^[0-9]{5,25}$/;
const CONN_COLS = 'id,user_id,project_id,waba_id,phone_number_id,access_token_enc,app_secret_enc,verify_token_enc,tx_optin_confirmed,status';

async function loadConn(admin: SupabaseClient, projectId: string): Promise<Conn | null> {
  const { data } = await admin.from('whatsapp_connections').select(CONN_COLS).eq('project_id', projectId).maybeSingle();
  return (data as Conn | null) ?? null;
}
const ready = (c: Conn | null): c is Conn & { access_token_enc: string; waba_id: string; phone_number_id: string } => !!c && c.status === 'connected' && !!c.access_token_enc && !!c.waba_id && !!c.phone_number_id;
function providerFor(d: WaDeps, c: Conn & { access_token_enc: string; waba_id: string; phone_number_id: string }): WaProvider {
  const { token } = decryptJson<{ token: string }>(c.access_token_enc, d.keys, tokAad(c.id)).value;
  return (d.provider ?? ((x: MetaCreds) => metaProvider(x)))({ accessToken: token, phoneNumberId: c.phone_number_id, wabaId: c.waba_id });
}
async function ownProject(d: WaDeps, userId: string, projectId: string) {
  const { data } = await d.admin.from('projects').select('id,name').eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Project not found', 404);
  return data as { id: string; name: string };
}
async function storeInfo(d: WaDeps, projectId: string) {
  const { data: p } = await d.admin.from('projects').select('name').eq('id', projectId).maybeSingle();
  const { data: i } = await d.admin.from('integrations').select('external_account_id,config').eq('project_id', projectId).eq('provider', 'woocommerce').neq('status', 'disconnected').limit(1).maybeSingle();
  const base = ((i?.config ?? {}) as { store_base_url?: string }).store_base_url ?? (i?.external_account_id ? `https://${i.external_account_id}` : '');
  return { name: String((p as { name?: string } | null)?.name ?? 'Our store'), cartUrl: base ? base.replace(/\/$/, '') + '/cart' : '' };
}

export async function connectWhatsapp(d: WaDeps, userId: string, v: { projectId: string; wabaId?: unknown; phoneNumberId?: unknown; accessToken?: unknown; appSecret?: unknown; txOptin?: unknown }) {
  await ownProject(d, userId, v.projectId);
  const wabaId = String(v.wabaId ?? '').trim(), phoneNumberId = String(v.phoneNumberId ?? '').trim(), existing = await loadConn(d.admin, v.projectId);
  if (!ID.test(wabaId)) throw bad('Enter the WhatsApp Business Account ID (numbers only).');
  if (!ID.test(phoneNumberId)) throw bad('Enter the Phone Number ID (numbers only, not the phone number itself).');
  const token = String(v.accessToken ?? '').trim(), secret = String(v.appSecret ?? '').trim();
  if (!token && !existing?.access_token_enc) throw bad('Paste your permanent access token.');
  if (token && (token.length < 20 || token.length > 1000 || /\s/.test(token))) throw bad('That access token looks invalid.');
  if (!secret && !existing?.app_secret_enc) throw bad('Paste your Meta App Secret. It is used to check that webhook messages really come from WhatsApp.');
  if (secret && !/^[A-Za-z0-9]{16,64}$/.test(secret)) throw bad('That App Secret looks invalid (letters and numbers only).');
  const id = existing?.id ?? randomUUID();
  const useToken = token || decryptJson<{ token: string }>(existing!.access_token_enc!, d.keys, tokAad(id)).value.token;
  const prov = (d.provider ?? ((x: MetaCreds) => metaProvider(x)))({ accessToken: useToken, phoneNumberId, wabaId });
  const check = await prov.verify();
  if (!check.ok) throw bad(check.detail, check.busy ? 502 : 400);
  // Make Meta send this account's replies and statuses to the app webhook (best effort: sending works without it).
  const sub = prov.subscribeApp ? await prov.subscribeApp().catch(() => ({ ok: false, error: 'could not be reached' })) : { ok: true };
  if (!sub.ok) check.detail = `Connected, but replies are not reaching Andaza: ${sub.error ?? 'WhatsApp refused'}. The token needs whatsapp_business_management for this account.`;
  let verifyToken: string | null = null;
  const row: Record<string, unknown> = { waba_id: wabaId, phone_number_id: phoneNumberId, display_phone: check.displayPhone || null, verified_name: check.verifiedName || null, quality_rating: check.quality || null, status: 'connected', status_detail: check.detail, last_checked_at: nowOf(d).toISOString(), tx_optin_confirmed: v.txOptin === undefined ? (existing?.tx_optin_confirmed ?? false) : v.txOptin === true };
  if (token) row.access_token_enc = encryptJson({ token }, d.keys.current, tokAad(id));
  if (secret) row.app_secret_enc = encryptJson({ secret }, d.keys.current, secAad(id));
  if (!existing?.verify_token_enc) { verifyToken = randomBytes(24).toString('hex'); row.verify_token_enc = encryptJson({ token: verifyToken }, d.keys.current, verAad(id)); }
  const { error } = existing ? await d.admin.from('whatsapp_connections').update(row).eq('id', id) : await d.admin.from('whatsapp_connections').insert({ id, user_id: userId, project_id: v.projectId, ...row });
  if (error) throw new ServiceError('internal', 'Could not save the WhatsApp settings', 500);
  return { connectionId: id, displayPhone: check.displayPhone ?? null, verifiedName: check.verifiedName ?? null, verifyToken };   // the verify token is shown once
}
export async function newVerifyToken(d: WaDeps, userId: string, projectId: string) {
  await ownProject(d, userId, projectId);
  const c = await loadConn(d.admin, projectId); if (!c) throw bad('Connect WhatsApp first.');
  const verifyToken = randomBytes(24).toString('hex');
  const { error } = await d.admin.from('whatsapp_connections').update({ verify_token_enc: encryptJson({ token: verifyToken }, d.keys.current, verAad(c.id)) }).eq('id', c.id);
  if (error) throw new ServiceError('internal', 'Could not save the verify token', 500);
  return { verifyToken };
}
export async function setTxOptin(d: WaDeps, userId: string, v: { projectId: string; value: unknown }) {
  await ownProject(d, userId, v.projectId);
  const c = await loadConn(d.admin, v.projectId); if (!c) throw bad('Connect WhatsApp first.');
  await d.admin.from('whatsapp_connections').update({ tx_optin_confirmed: v.value === true }).eq('id', c.id);
  return { txOptin: v.value === true };
}
export async function disconnectWhatsapp(d: WaDeps, userId: string, projectId: string) {
  await ownProject(d, userId, projectId);
  const c = await loadConn(d.admin, projectId); if (!c) return { disconnected: true };
  await d.admin.from('whatsapp_connections').update({ access_token_enc: null, app_secret_enc: null, verify_token_enc: null, status: 'needs_setup', status_detail: 'Disconnected', tx_optin_confirmed: false }).eq('id', c.id);
  return { disconnected: true };
}

/** Copies the approved templates and their status from WhatsApp. Templates removed in WhatsApp are removed here; rules that used them go with them. */
export async function syncTemplates(d: WaDeps, userId: string, projectId: string) {
  await ownProject(d, userId, projectId);
  const c = await loadConn(d.admin, projectId); if (!ready(c)) throw bad('Connect WhatsApp first (WhatsApp settings).');
  const r = await providerFor(d, c).listTemplates();
  if (!r.ok) throw bad(r.error, r.busy ? 502 : 400);
  const rows = r.templates.filter((t) => t.name && t.language).map((t) => { const x = describeTemplate(t); return { user_id: c.user_id, project_id: projectId, meta_id: t.id || null, name: t.name.slice(0, 512), language: t.language.slice(0, 20), category: t.category, status: t.status, rejected_reason: t.rejected_reason?.slice(0, 300) ?? null, components: t.components, body: x.body.slice(0, 4096), param_count: Math.min(20, x.paramCount), supported: x.supported, unsupported_reason: x.reason, buttons: x.buttons, synced_at: nowOf(d).toISOString() }; });
  if (rows.length) { const { error } = await d.admin.from('whatsapp_templates').upsert(rows, { onConflict: 'project_id,name,language' }); if (error) throw new ServiceError('internal', 'Could not save the templates', 500); }
  const { data: have } = await d.admin.from('whatsapp_templates').select('id,name,language').eq('project_id', projectId);
  const keep = new Set(rows.map((x) => `${x.name}|${x.language}`));
  const gone = ((have ?? []) as { id: string; name: string; language: string }[]).filter((t) => !keep.has(`${t.name}|${t.language}`)).map((t) => t.id);
  if (gone.length) await d.admin.from('whatsapp_templates').delete().in('id', gone);
  await d.admin.from('whatsapp_connections').update({ templates_synced_at: nowOf(d).toISOString() }).eq('id', c.id);
  return { synced: rows.length, removed: gone.length, approved: rows.filter((x) => x.status === 'APPROVED').length };
}

async function getTemplate(d: WaDeps, projectId: string, id: string): Promise<Tpl> {
  const { data } = await d.admin.from('whatsapp_templates').select('id,name,language,category,status,body,param_count,supported').eq('id', id).eq('project_id', projectId).maybeSingle();
  if (!data) throw bad('Choose a template (press Sync templates first).');
  return data as Tpl;
}
const checkParams = (t: Tpl, params: unknown): string[] => {
  const p = Array.isArray(params) ? params.map((x) => String(x ?? '')) : [];
  if (p.length !== t.param_count) throw bad(`This template has ${t.param_count} variable${t.param_count === 1 ? '' : 's'}. Fill in each one.`);
  if (p.some((x) => !x.trim() || x.length > 200)) throw bad('Every variable needs a value (up to 200 characters).');
  const unknown = unknownVariables(...p); if (unknown.length) throw bad(`These variables are not recognised: ${unknown.map((u) => `{{${u}}}`).join(', ')}.`);
  return p;
};
const usable = (t: Tpl) => { if (t.status !== 'APPROVED') throw bad('WhatsApp has not approved this template.'); if (!t.supported) throw bad('This template type is not supported yet.'); };

/** Which approved template is sent for which order event. */
export async function saveRule(d: WaDeps, userId: string, v: { projectId: string; event?: unknown; templateId?: unknown; params?: unknown; enabled?: unknown }) {
  await ownProject(d, userId, v.projectId);
  const event = String(v.event ?? ''); if (!TX_EVENTS.some((e) => e.event === event)) throw bad('Unknown order event.');
  const t = await getTemplate(d, v.projectId, String(v.templateId ?? '')), params = checkParams(t, v.params);
  if (v.enabled === true) usable(t);
  const { error } = await d.admin.from('whatsapp_rules').upsert({ user_id: userId, project_id: v.projectId, event, template_id: t.id, params, enabled: v.enabled === true }, { onConflict: 'project_id,event' });
  if (error) throw new ServiceError('internal', 'Could not save the rule', 500);
  return { saved: true };
}
export async function deleteRule(d: WaDeps, userId: string, v: { projectId: string; event?: unknown }) {
  await ownProject(d, userId, v.projectId);
  await d.admin.from('whatsapp_rules').delete().eq('project_id', v.projectId).eq('event', String(v.event ?? ''));
  return { deleted: true };
}

export async function sendTest(d: WaDeps, userId: string, v: { projectId: string; to?: unknown; templateId?: unknown; params?: unknown }) {
  await ownProject(d, userId, v.projectId);
  const c = await loadConn(d.admin, v.projectId); if (!ready(c)) throw bad('Connect WhatsApp first (WhatsApp settings).');
  const to = normalizePhone(v.to); if (!to) throw bad('Enter your own WhatsApp number with the country code, for example +923001234567.');
  const { data: ok } = await d.admin.rpc('rate_limit_hit', { p_key: `watest:${userId}`, p_limit: 10, p_window_seconds: 3600 });
  if (!ok) throw new ServiceError('rate_limited', 'Too many test messages. Try again in an hour.', 429);
  const t = await getTemplate(d, v.projectId, String(v.templateId ?? '')); usable(t);
  const store = await storeInfo(d, v.projectId), vars = { ...PREVIEW_VARS, store_name: store.name, cart_url: store.cartUrl || PREVIEW_VARS.cart_url };
  const params = checkParams(t, v.params).map((p) => cleanParam(renderText(p, vars)));
  const r = await providerFor(d, c).send({ to, kind: 'template', template: { name: t.name, language: t.language, params } });
  if (!r.ok) throw bad(r.error ?? 'The test message could not be sent.', 502);
  return { sent: true };
}

/** Sends queued messages (one project, optionally one campaign or kind) until the time budget or the limit runs out. */
/** The button payloads for an order-confirmation message: the confirm and decline buttons carry the question's id, any other button a harmless marker. */
async function confirmPayloads(admin: WaDeps['admin'], confirmationId: string): Promise<(string | null)[]> {
  const { data: c } = await admin.from('order_confirmations').select('project_id').eq('id', confirmationId).maybeSingle();
  const pid = (c as { project_id?: string } | null)?.project_id; if (!pid) return [];
  const [{ data: st }, ] = await Promise.all([admin.from('confirmation_settings').select('template_id,confirm_button,decline_button').eq('project_id', pid).maybeSingle()]);
  const s = st as { template_id: string | null; confirm_button: number; decline_button: number } | null; if (!s?.template_id) return [];
  const { data: t } = await admin.from('whatsapp_templates').select('buttons').eq('id', s.template_id).maybeSingle();
  const btns = ((t as { buttons?: { type: string }[] } | null)?.buttons ?? []);
  return btns.map((b, i) => (b.type !== 'QUICK_REPLY' ? null : `cf:${confirmationId}:${i === s.confirm_button ? 'y' : i === s.decline_button ? 'n' : 'x'}`));
}
export async function processQueue(d: WaDeps, projectId: string, o: { campaignId?: string | null; kind?: 'promotional' | 'transactional' | 'service' | null; limit: number; deadline: number }) {
  const out = { sent: 0, failed: 0 };
  const c = await loadConn(d.admin, projectId);
  if (!ready(c)) return { ...out, blocked: true };
  const store = await storeInfo(d, projectId), provider = providerFor(d, c);
  const hosts = await storeHosts(d.admin, projectId);
  const tpls = new Map<string, Tpl | null>(), camps = new Map<string, string[] | null>(), rules = new Map<string, string[] | null>();
  let done = 0, authFailed = false;
  while (done < o.limit && Date.now() < o.deadline && !authFailed) {
    const { data: rows, error } = await d.admin.rpc('wa_claim_batch', { p_project: projectId, p_campaign: o.campaignId ?? null, p_kind: o.kind ?? null, p_limit: Math.min(30, o.limit - done) });
    if (error) throw new ServiceError('internal', 'Could not read the send queue', 500);
    const batch = (rows ?? []) as { id: string; kind: string; phone: string; event: string | null; vars: Record<string, string>; campaign_id: string | null; template_id: string | null; body: string; customer_name: string | null }[];
    if (batch.length === 0) break;
    done += batch.length;
    const fail = async (id: string, msg: string) => { await d.admin.rpc('wa_record_result', { p_id: id, p_ok: false, p_provider_id: null, p_body: null, p_error_code: null, p_error: msg, p_retry: false }); out.failed++; };
    const autoOf = new Map<string, string>();
    { const { data: au } = await d.admin.from('whatsapp_messages').select('id,automation_id').in('id', batch.map((b) => b.id)); for (const a of (au ?? []) as { id: string; automation_id: string | null }[]) if (a.automation_id) autoOf.set(a.id, a.automation_id); }
    const prepared: { id: string; msg: Parameters<WaProvider['send']>[0]; body: string }[] = [];
    for (const r of batch) {
      if (r.kind === 'service') { prepared.push({ id: r.id, msg: { to: r.phone, kind: 'text', text: r.body }, body: r.body }); continue; }
      if (!r.template_id) { await fail(r.id, 'No template was chosen'); continue; }
      if (!tpls.has(r.template_id)) { const { data } = await d.admin.from('whatsapp_templates').select('id,name,language,category,status,body,param_count,supported').eq('id', r.template_id).maybeSingle(); tpls.set(r.template_id, (data as Tpl | null)); }
      const t = tpls.get(r.template_id);
      let raw: string[] | null = null, vars: Record<string, string>, confirm: string | null = null;
      if (r.kind === 'promotional' && r.campaign_id) {
        if (!camps.has(r.campaign_id)) { const { data } = await d.admin.from('whatsapp_campaigns').select('params').eq('id', r.campaign_id).maybeSingle(); camps.set(r.campaign_id, data ? ((data as { params: string[] }).params) : null); }
        raw = camps.get(r.campaign_id) ?? null; vars = { customer_name: r.customer_name?.trim() || 'there', store_name: store.name, cart_url: store.cartUrl, product_name: '' };
      } else if (!r.event && Array.isArray((r.vars as { _params?: unknown } | null)?._params)) {      // an automation step: its own variables, filled from the run
        const { _params, _confirm, ...rest } = r.vars as Record<string, unknown>; if (typeof _confirm === 'string') confirm = _confirm; raw = (_params as unknown[]).map((x) => String(x ?? '')); vars = { store_name: store.name, cart_url: store.cartUrl, ...(rest as Record<string, string>) };
      } else {
        const ev = r.event ?? ''; if (!rules.has(ev)) { const { data } = await d.admin.from('whatsapp_rules').select('params,enabled').eq('project_id', projectId).eq('event', ev).maybeSingle(); rules.set(ev, data && (data as { enabled: boolean }).enabled ? ((data as { params: string[] }).params) : null); }
        raw = rules.get(ev) ?? null; vars = { store_name: store.name, cart_url: store.cartUrl, ...(r.vars ?? {}) };
      }
      if (!t || !raw) { await fail(r.id, 'The template or rule is missing or switched off'); continue; }
      if (raw.length !== t.param_count) { await fail(r.id, 'The template variables no longer match the template. Sync templates and check the rule or campaign.'); continue; }
      const tag: Tag | null = r.campaign_id && r.kind === 'promotional' ? { kind: 'whatsapp_campaign', id: r.campaign_id, medium: 'whatsapp' } : autoOf.has(r.id) ? { kind: 'automation', id: autoOf.get(r.id)!, medium: 'whatsapp' } : null;
      const params = raw.map((p) => { const v = cleanParam(renderText(String(p), vars)); return tag && hosts.size ? tagText(v, tag, hosts) : v; });
      prepared.push({ id: r.id, msg: { to: r.phone, kind: 'template', template: { name: t.name, language: t.language, params, ...(confirm ? { buttonPayloads: await confirmPayloads(d.admin, confirm) } : {}) } }, body: fillBody(t.body, params) });
    }
    for (let i = 0; i < prepared.length; i += 5) {
      const chunk = prepared.slice(i, i + 5);
      const results = await Promise.all(chunk.map((p) => provider.send(p.msg).catch(() => ({ ok: false, error: 'WhatsApp could not be reached', retry: false }) as Awaited<ReturnType<WaProvider['send']>>)));
      for (const [k, p] of chunk.entries()) {
        const res = results[k];
        await d.admin.rpc('wa_record_result', { p_id: p.id, p_ok: res.ok, p_provider_id: res.providerId ?? null, p_body: p.body, p_error_code: res.code ?? null, p_error: res.error ?? null, p_retry: !!res.retry });
        if (res.ok) out.sent++; else out.failed++;
        if (res.authFailed) authFailed = true;
      }
      if (authFailed || Date.now() > o.deadline) break;
    }
    if (authFailed) await d.admin.from('whatsapp_connections').update({ status: 'needs_attention', status_detail: 'WhatsApp rejected the access token. Paste a new permanent token in WhatsApp settings.' }).eq('id', c.id);
  }
  await d.admin.rpc('wa_finish_campaigns', { p_project: projectId });
  return out;
}

async function ownCampaign(d: WaDeps, userId: string, id: string) {
  const { data } = await d.admin.from('whatsapp_campaigns').select('id,project_id,template_id,params,audience,status').eq('id', id).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Campaign not found', 404);
  return data as { id: string; project_id: string; template_id: string | null; params: unknown; audience: string; status: string };
}
async function progress(d: WaDeps, id: string) {
  const { data: c } = await d.admin.from('whatsapp_campaigns').select('status,total_recipients').eq('id', id).maybeSingle();
  const { count } = await d.admin.from('whatsapp_messages').select('id', { count: 'exact', head: true }).eq('campaign_id', id).in('status', ['queued', 'sending']);
  return { status: (c as { status: string } | null)?.status ?? 'unknown', total: (c as { total_recipients: number } | null)?.total_recipients ?? 0, remaining: count ?? 0 };
}
export async function startCampaign(d: WaDeps, userId: string, v: { campaignId: string }, budgetMs = 40_000) {
  const camp = await ownCampaign(d, userId, v.campaignId);
  if (camp.status !== 'draft' && camp.status !== 'scheduled') throw bad('This campaign has already been sent or is sending.', 409);
  const c = await loadConn(d.admin, camp.project_id); if (!ready(c)) throw bad('Connect WhatsApp first (WhatsApp settings).');
  if (!camp.template_id) throw bad('Choose an approved template first.');
  const t = await getTemplate(d, camp.project_id, camp.template_id); usable(t); checkParams(t, camp.params);
  if (t.category === 'AUTHENTICATION') throw bad('Authentication templates cannot be used for campaigns.');
  const ids = await d.audience(camp.project_id, camp.audience);
  if (ids.length > 50_000) throw bad('This audience is larger than one campaign can send. Use a smaller segment.');
  const { data, error } = await d.admin.rpc('wa_queue_campaign', { p_campaign: camp.id, p_customers: ids });
  if (error) { const m = error.message.includes('already') ? 'This campaign has already been sent or is sending.' : error.message.includes('approved') ? 'WhatsApp has not approved this template.' : 'Could not start the campaign'; throw new ServiceError('internal', m, m.startsWith('Could') ? 500 : 409); }
  const q = data as { queued: number; skipped: number };
  if (q.queued > 0) await processQueue(d, camp.project_id, { campaignId: camp.id, kind: 'promotional', limit: 100, deadline: Date.now() + budgetMs });
  return { queued: q.queued, skipped: q.skipped, ...(await progress(d, camp.id)) };
}
export async function continueCampaign(d: WaDeps, userId: string, v: { campaignId: string }, budgetMs = 40_000) {
  const camp = await ownCampaign(d, userId, v.campaignId);
  if (camp.status === 'sending') await processQueue(d, camp.project_id, { campaignId: camp.id, kind: 'promotional', limit: 300, deadline: Date.now() + budgetMs });
  return progress(d, camp.id);
}
export async function cancelCampaign(d: WaDeps, userId: string, v: { campaignId: string }) {
  const camp = await ownCampaign(d, userId, v.campaignId);
  const { data } = await d.admin.rpc('wa_cancel_campaign', { p_campaign: camp.id });
  return { cancelledMessages: Number(data ?? 0) };
}

/** A free-text reply to a customer, only inside WhatsApp's 24-hour window (the database refuses otherwise). */
export async function replyToCustomer(d: WaDeps, userId: string, v: { projectId: string; customerId?: unknown; body?: unknown }) {
  await ownProject(d, userId, v.projectId);
  const c = await loadConn(d.admin, v.projectId); if (!ready(c)) throw bad('Connect WhatsApp first (WhatsApp settings).');
  const body = String(v.body ?? '').trim();
  const { data: id, error } = await d.admin.rpc('wa_queue_reply', { p_project: v.projectId, p_customer: String(v.customerId ?? ''), p_body: body, p_key: `reply:${randomUUID()}` });
  if (error) throw bad(/24 hours|opted out|phone|Write a message|Customer not found/.test(error.message) ? error.message : 'Could not queue the reply');
  await processQueue(d, v.projectId, { kind: 'service', limit: 5, deadline: Date.now() + 15_000 });
  const { data: m } = await d.admin.from('whatsapp_messages').select('status,error').eq('id', id as string).maybeSingle();
  const st = m as { status: string; error: string | null } | null;
  if (st?.status === 'failed') throw bad(st.error ?? 'WhatsApp could not deliver the reply.', 502);
  return { status: st?.status ?? 'queued' };
}

/** Order notifications for one WooCommerce order. Never throws: a WhatsApp problem must not fail the order webhook. */
export async function queueOrderWhatsapp(d: WaDeps, projectId: string, order: Record<string, unknown>, currency: string): Promise<{ queued: number }> {
  try {
    const c = await loadConn(d.admin, projectId); if (!ready(c)) return { queued: 0 };
    const { data: rl } = await d.admin.from('whatsapp_rules').select('event,template_id').eq('project_id', projectId).eq('enabled', true);
    const rules = new Map(((rl ?? []) as { event: string; template_id: string }[]).map((r) => [r.event, r.template_id]));
    if (rules.size === 0) return { queued: 0 };
    const store = await storeInfo(d, projectId);
    const events = txEventsFor(order, { storeName: store.name, currency, cartUrl: store.cartUrl, now: nowOf(d).getTime() }, false).filter((e) => rules.has(e.event));
    if (events.length === 0) return { queued: 0 };
    const { data: ord } = await d.admin.from('orders').select('customer_id').eq('project_id', projectId).eq('external_id', String(order.id)).limit(1).maybeSingle();
    let queued = 0;
    for (const e of events) {
      const { data } = await d.admin.rpc('wa_queue_tx', { p_project: projectId, p_customer: (ord as { customer_id?: string } | null)?.customer_id ?? null, p_phone: normalizePhone(e.phone) ?? '', p_event: e.event, p_template: rules.get(e.event), p_key: e.key, p_vars: e.vars });
      if (data) queued++;
    }
    if (queued) await processQueue(d, projectId, { kind: 'transactional', limit: 10, deadline: Date.now() + 10_000 });
    return { queued };
  } catch (e) { console.error('[whatsapp] order messages failed:', (e as Error).message); return { queued: 0 }; }
}

/** GET handshake from Meta when the webhook URL is saved. */
export async function whatsappHandshake(d: WaDeps, connectionId: string, q: { mode: string | null; token: string | null; challenge: string | null }): Promise<string | null> {
  const { data } = await d.admin.from('whatsapp_connections').select('id,verify_token_enc').eq('id', connectionId).maybeSingle();
  const c = data as { id: string; verify_token_enc: string | null } | null; if (!c?.verify_token_enc) return null;
  try { return verifyHandshake(q, decryptJson<{ token: string }>(c.verify_token_enc, d.keys, verAad(c.id)).value.token); } catch { return null; }
}
/** POST from Meta: delivery statuses, customer messages and template approvals. Every request must carry a valid signature. */
export async function handleWhatsappWebhook(d: WaDeps, connectionId: string, raw: string, signature: string | null): Promise<{ status: number; body: Record<string, unknown>; projectId?: string; taps?: { phone: string; payload: string }[] }> {
  const { data } = await d.admin.from('whatsapp_connections').select(CONN_COLS).eq('id', connectionId).maybeSingle();
  const c = data as Conn | null;
  if (!c || !c.app_secret_enc || !c.phone_number_id) return { status: 404, body: { ok: false } };
  let secret: string; try { secret = decryptJson<{ secret: string }>(c.app_secret_enc, d.keys, secAad(c.id)).value.secret; } catch { return { status: 500, body: { ok: false } }; }
  if (!verifyMetaSignature(raw, signature, secret)) return { status: 401, body: { ok: false } };
  const { data: okRate } = await d.admin.rpc('rate_limit_hit', { p_key: `wahook:${c.id}`, p_limit: 1200, p_window_seconds: 60 });
  if (!okRate) return { status: 429, body: { ok: false } };
  let parsed: ReturnType<typeof parseMetaPayload>; try { parsed = parseMetaPayload(JSON.parse(raw), c.phone_number_id); } catch { return { status: 200, body: { ok: true, ignored: true } }; }
  let failedWrites = 0;
  for (const s of parsed.statuses) { const r = await d.admin.rpc('wa_apply_status', { p_project: c.project_id, p_provider_id: s.id, p_status: s.status, p_at: s.at, p_error_code: s.code, p_error: s.error }); if (r.error) failedWrites++; }
  for (const m of parsed.inbound) { const r = await d.admin.rpc('wa_record_inbound', { p_project: c.project_id, p_provider_id: m.id, p_phone: m.phone, p_body: m.body, p_type: m.type, p_at: m.at }); if (r.error) failedWrites++; }
  for (const t of parsed.templates) await d.admin.from('whatsapp_templates').update({ status: t.status, rejected_reason: t.reason, synced_at: nowOf(d).toISOString() }).eq('project_id', c.project_id).eq('meta_id', t.metaId);
  if (failedWrites) return { status: 500, body: { ok: false } };      // Meta retries a failed delivery
  return { status: 200, body: { ok: true, statuses: parsed.statuses.length, inbound: parsed.inbound.length }, projectId: c.project_id, taps: parsed.inbound.filter((m) => m.payload).map((m) => ({ phone: m.phone, payload: m.payload! })) };
}

/** Scheduled job: start campaigns that are due, keep sending, and retry queued messages. */
export async function runDueWhatsapp(d: WaDeps, deadline: number) {
  const out = { started: 0, errors: 0 };
  const { data: due } = await d.admin.from('whatsapp_campaigns').select('id,user_id').eq('status', 'scheduled').lte('scheduled_at', nowOf(d).toISOString()).limit(20);
  for (const c of (due ?? []) as { id: string; user_id: string }[]) {
    if (Date.now() > deadline - 5000) break;
    try { await startCampaign(d, c.user_id, { campaignId: c.id }, Math.max(2000, deadline - Date.now() - 3000)); out.started++; } catch (e) { out.errors++; console.error('[whatsapp] scheduled campaign failed:', (e as Error).message); await d.admin.from('whatsapp_campaigns').update({ status: 'failed', finished_at: nowOf(d).toISOString() }).eq('id', c.id); }
  }
  const { data: busy } = await d.admin.from('whatsapp_messages').select('project_id').eq('direction', 'out').in('status', ['queued', 'sending']).limit(200);
  for (const pid of [...new Set(((busy ?? []) as { project_id: string }[]).map((r) => r.project_id))]) {
    if (Date.now() > deadline - 3000) break;
    try { await processQueue(d, pid, { limit: 150, deadline: deadline - 2000 }); } catch (e) { out.errors++; console.error('[whatsapp] queue failed:', (e as Error).message); }
  }
  return out;
}
