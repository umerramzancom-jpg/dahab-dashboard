// Email operations (framework free; the server entry in src/lib/server/email.ts binds the real database, key and audience loader).
// Safety rules that live here: promotional email needs a postal address and an unsubscribe link; consent is re-checked inside the database at the moment of sending;
// credentials are encrypted and never returned; every send is idempotent.
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { aadFor, decryptJson, encryptJson, type KeyRing } from '../integrations/crypto.ts';
import { ServiceError } from '../integrations/service-errors.ts';
import { storeHosts } from '../attribution/hosts.ts';
import { tagHtml, tagText, type Tag } from '../attribution/utm.ts';
import { fromHeader, resendProvider, type EmailProvider, type OutMessage } from './provider.ts';
import { PREVIEW_VARS, renderEmail, unknownVariables } from './render.ts';
import { txEmailsFor } from './transactional.ts';
import { readUnsubToken, unsubToken } from './unsubscribe.ts';
import { mapResendEvent, verifySvix } from './webhook.ts';

export interface EmailDeps { admin: SupabaseClient; keys: KeyRing; baseUrl: string; audience: (projectId: string, key: string) => Promise<string[]>; now?: () => Date; provider?: (apiKey: string) => EmailProvider }
interface Conn { id: string; user_id: string; project_id: string; from_email: string | null; from_name: string | null; reply_to: string | null; postal_address: string | null; api_key_enc: string | null; webhook_secret_enc: string | null; status: string; domain_status: string | null }
interface Template { subject: string; body: string; button_text: string | null; button_url: string | null; enabled?: boolean }
const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
const keyAad = (id: string) => aadFor(`email-key:${id}`), hookAad = (id: string) => aadFor(`email-webhook:${id}`);
const nowOf = (d: EmailDeps) => (d.now ?? (() => new Date()))();
const bad = (m: string, status = 400) => new ServiceError('invalid_input', m, status);

async function loadConn(admin: SupabaseClient, projectId: string): Promise<Conn | null> {
  const { data } = await admin.from('email_connections').select('id,user_id,project_id,from_email,from_name,reply_to,postal_address,api_key_enc,webhook_secret_enc,status,domain_status').eq('project_id', projectId).maybeSingle();
  return (data as Conn | null) ?? null;
}
const ready = (c: Conn | null): c is Conn & { api_key_enc: string; from_email: string } => !!c && c.status === 'connected' && !!c.api_key_enc && !!c.from_email;
function providerFor(d: EmailDeps, c: Conn): EmailProvider {
  const { apiKey } = decryptJson<{ apiKey: string }>(c.api_key_enc!, d.keys, keyAad(c.id)).value;
  return (d.provider ?? ((k: string) => resendProvider(k)))(apiKey);
}
async function ownProject(d: EmailDeps, userId: string, projectId: string) {
  const { data } = await d.admin.from('projects').select('id,name').eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Project not found', 404);
  return data as { id: string; name: string };
}
async function storeInfo(d: EmailDeps, projectId: string) {
  const { data: p } = await d.admin.from('projects').select('name').eq('id', projectId).maybeSingle();
  const { data: i } = await d.admin.from('integrations').select('external_account_id,config').eq('project_id', projectId).eq('provider', 'woocommerce').neq('status', 'disconnected').limit(1).maybeSingle();
  const base = ((i?.config ?? {}) as { store_base_url?: string }).store_base_url ?? (i?.external_account_id ? `https://${i.external_account_id}` : '');
  return { name: String((p as { name?: string } | null)?.name ?? 'Our store'), cartUrl: base ? base.replace(/\/$/, '') + '/cart' : '' };
}
const cleanFrom = (v: { fromEmail?: unknown; fromName?: unknown; replyTo?: unknown; postalAddress?: unknown }) => {
  const fromEmail = String(v.fromEmail ?? '').trim().toLowerCase(), fromName = String(v.fromName ?? '').trim(), replyTo = String(v.replyTo ?? '').trim().toLowerCase(), postal = String(v.postalAddress ?? '').trim();
  if (!EMAIL.test(fromEmail) || fromEmail.length > 200) throw bad('Enter the email address you send from, for example hello@yourstore.com.');
  if (fromName.length < 1 || fromName.length > 80) throw bad('Enter the sender name customers will see (up to 80 characters).');
  if (replyTo && !EMAIL.test(replyTo)) throw bad('The reply-to address is not valid.');
  if (postal && (postal.length < 5 || postal.length > 300)) throw bad('Enter your business postal address (5 to 300 characters).');
  return { from_email: fromEmail, from_name: fromName, reply_to: replyTo || null, postal_address: postal || null };
};

export async function connectEmail(d: EmailDeps, userId: string, v: { projectId: string; apiKey?: unknown; fromEmail?: unknown; fromName?: unknown; replyTo?: unknown; postalAddress?: unknown }) {
  await ownProject(d, userId, v.projectId);
  const fields = cleanFrom(v), existing = await loadConn(d.admin, v.projectId);
  const apiKey = String(v.apiKey ?? '').trim();
  if (!apiKey && !existing?.api_key_enc) throw bad('Paste your Resend API key.');
  if (apiKey && (apiKey.length < 10 || apiKey.length > 200 || /\s/.test(apiKey))) throw bad('That API key looks invalid.');
  const id = existing?.id ?? randomUUID();
  const key = apiKey || decryptJson<{ apiKey: string }>(existing!.api_key_enc!, d.keys, keyAad(id)).value.apiKey;
  const check = await (d.provider ?? ((k: string) => resendProvider(k)))(key).verify(fields.from_email);
  if (!check.ok) throw bad(check.detail, check.busy ? 502 : 400);
  const row = { ...fields, status: 'connected', status_detail: check.detail, domain_status: check.domainStatus, last_checked_at: nowOf(d).toISOString(), ...(apiKey ? { api_key_enc: encryptJson({ apiKey }, d.keys.current, keyAad(id)) } : {}) };
  const { error } = existing ? await d.admin.from('email_connections').update(row).eq('id', id) : await d.admin.from('email_connections').insert({ id, user_id: userId, project_id: v.projectId, ...row });
  if (error) throw new ServiceError('internal', 'Could not save the email settings', 500);
  return { connectionId: id, domainStatus: check.domainStatus, detail: check.detail };
}
export async function saveWebhookSecret(d: EmailDeps, userId: string, v: { projectId: string; secret?: unknown }) {
  await ownProject(d, userId, v.projectId);
  const c = await loadConn(d.admin, v.projectId); if (!c) throw bad('Connect Resend first.');
  const s = String(v.secret ?? '').trim();
  if (!/^whsec_[A-Za-z0-9+/=_-]{16,200}$/.test(s)) throw bad('Paste the signing secret from Resend. It starts with whsec_.');
  const { error } = await d.admin.from('email_connections').update({ webhook_secret_enc: encryptJson({ secret: s }, d.keys.current, hookAad(c.id)) }).eq('id', c.id);
  if (error) throw new ServiceError('internal', 'Could not save the secret', 500);
  return { saved: true };
}
export async function disconnectEmail(d: EmailDeps, userId: string, projectId: string) {
  await ownProject(d, userId, projectId);
  const c = await loadConn(d.admin, projectId); if (!c) return { disconnected: true };
  await d.admin.from('email_connections').update({ api_key_enc: null, webhook_secret_enc: null, status: 'needs_setup', status_detail: 'Disconnected', domain_status: null }).eq('id', c.id);
  return { disconnected: true };
}

function build(d: EmailDeps, c: Conn, store: { name: string; cartUrl: string }, t: Template, vars: Record<string, string>, promotional: boolean, customerId: string | null): { subject: string; html: string; text: string; headers?: Record<string, string> } {
  const tok = promotional && customerId ? unsubToken(c.project_id, customerId, d.keys) : null, url = tok ? `${d.baseUrl}/unsubscribe/${tok}` : undefined;
  const r = renderEmail({ subject: t.subject, body: t.body, buttonText: t.button_text, buttonUrl: t.button_url }, { cart_url: store.cartUrl, ...vars }, { storeName: store.name, promotional, unsubscribeUrl: url, postalAddress: c.postal_address });
  return { ...r, headers: tok ? { 'List-Unsubscribe': `<${d.baseUrl}/api/unsubscribe/${tok}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined };
}

export async function sendTest(d: EmailDeps, userId: string, v: { projectId: string; to?: unknown; subject?: unknown; body?: unknown; buttonText?: unknown; buttonUrl?: unknown; promotional?: unknown }) {
  await ownProject(d, userId, v.projectId);
  const to = String(v.to ?? '').trim();
  if (!EMAIL.test(to)) throw bad('Enter the email address to send the test to.');
  const c = await loadConn(d.admin, v.projectId); if (!ready(c)) throw bad('Connect your email provider first (Email settings).');
  const { data: ok } = await d.admin.rpc('rate_limit_hit', { p_key: `emailtest:${userId}`, p_limit: 10, p_window_seconds: 3600 });
  if (!ok) throw new ServiceError('rate_limited', 'Too many test emails. Try again in an hour.', 429);
  const subject = String(v.subject ?? ''), body = String(v.body ?? '');
  if (!subject.trim() || !body.trim()) throw bad('Add a subject and a message first.');
  const store = await storeInfo(d, v.projectId);
  const m = build(d, c, store, { subject: '[Test] ' + subject, body, button_text: v.buttonText ? String(v.buttonText) : null, button_url: v.buttonUrl ? String(v.buttonUrl) : null }, { ...PREVIEW_VARS, store_name: store.name }, !!v.promotional, null);
  const [r] = await providerFor(d, c).send([{ id: randomUUID(), from: fromHeader(c.from_name, c.from_email), to, replyTo: c.reply_to ?? undefined, subject: m.subject, html: m.html, text: m.text }]);
  if (!r.ok) throw bad(r.error ?? 'The test email could not be sent.', 502);
  return { sent: true };
}

/** Sends queued messages (one project, optionally one campaign or one kind) until the time budget or the limit runs out. */
export async function processQueue(d: EmailDeps, projectId: string, o: { campaignId?: string | null; kind?: 'promotional' | 'transactional' | null; limit: number; deadline: number }) {
  const out = { sent: 0, failed: 0 };
  const c = await loadConn(d.admin, projectId);
  if (!ready(c)) return { ...out, blocked: true };
  const store = await storeInfo(d, projectId), provider = providerFor(d, c);
  const hosts = await storeHosts(d.admin, projectId);
  const camps = new Map<string, Template | null>(), txt = new Map<string, Template | null>(), byId = new Map<string, Template | null>();
  let done = 0;
  while (done < o.limit && Date.now() < o.deadline) {
    const { data: rows, error } = await d.admin.rpc('email_claim_batch', { p_project: projectId, p_campaign: o.campaignId ?? null, p_kind: o.kind ?? null, p_limit: Math.min(50, o.limit - done) });
    if (error) throw new ServiceError('internal', 'Could not read the send queue', 500);
    const batch = (rows ?? []) as { id: string; kind: string; customer_id: string | null; to_address: string; template_event: string | null; vars: Record<string, string>; campaign_id: string | null; customer_name: string | null; template_id?: string | null }[];
    if (batch.length === 0) break;
    done += batch.length;
    const autoOf = new Map<string, string>();
    { const { data: au } = await d.admin.from('message_logs').select('id,automation_id').in('id', batch.map((b) => b.id)); for (const a of (au ?? []) as { id: string; automation_id: string | null }[]) if (a.automation_id) autoOf.set(a.id, a.automation_id); }
    const msgs: OutMessage[] = [], meta = new Map<string, string>();
    for (const r of batch) {
      let t: Template | null = null, vars: Record<string, string> = {};
      if (r.kind === 'promotional' && r.campaign_id) {
        if (!camps.has(r.campaign_id)) { const { data } = await d.admin.from('email_campaigns').select('subject,body,button_text,button_url,featured_product').eq('id', r.campaign_id).maybeSingle(); camps.set(r.campaign_id, (data as Template | null)); }
        t = camps.get(r.campaign_id) ?? null;
        vars = { customer_name: r.customer_name?.trim() || 'there', customer_email: r.to_address, product_name: String((t as unknown as { featured_product?: string } | null)?.featured_product ?? '') };
      } else if (r.template_id) {                                    // an automation step: the template's wording, the run's variables
        if (!byId.has(r.template_id)) { const { data } = await d.admin.from('email_templates').select('subject,body,button_text,button_url').eq('id', r.template_id).maybeSingle(); byId.set(r.template_id, (data as Template | null)); }
        t = byId.get(r.template_id) ?? null; vars = { ...(r.vars ?? {}), customer_name: (r.vars?.customer_name ?? r.customer_name?.trim()) || 'there', customer_email: r.to_address };
      } else if (r.template_event) {
        if (!txt.has(r.template_event)) { const { data } = await d.admin.from('email_templates').select('subject,body,button_text,button_url,enabled').eq('project_id', projectId).eq('event', r.template_event).maybeSingle(); txt.set(r.template_event, (data as Template | null)); }
        t = txt.get(r.template_event) ?? null; vars = r.vars ?? {};
        if (t && t.enabled === false) t = null;
      }
      if (!t) { await d.admin.rpc('email_record_result', { p_id: r.id, p_ok: false, p_provider_id: null, p_subject: null, p_error: 'The template is missing or switched off', p_retry: false }); out.failed++; continue; }
      if (r.kind === 'promotional' && !c.postal_address) { await d.admin.rpc('email_record_result', { p_id: r.id, p_ok: false, p_provider_id: null, p_subject: null, p_error: 'Add your business postal address in Email settings. Promotional emails must show it.', p_retry: false }); out.failed++; continue; }
      const m = build(d, c, store, t, vars, r.kind === 'promotional', r.customer_id);
      const tag: Tag | null = r.campaign_id && r.kind === 'promotional' ? { kind: 'email_campaign', id: r.campaign_id, medium: 'email' } : autoOf.has(r.id) ? { kind: 'automation', id: autoOf.get(r.id)!, medium: 'email' } : null;
      if (tag && hosts.size) { m.html = tagHtml(m.html, tag, hosts); m.text = tagText(m.text, tag, hosts); }
      msgs.push({ id: r.id, from: fromHeader(c.from_name, c.from_email), to: r.to_address, replyTo: c.reply_to ?? undefined, subject: m.subject, html: m.html, text: m.text, headers: m.headers });
      meta.set(r.id, m.subject);
    }
    const results = msgs.length ? await provider.send(msgs) : [];
    let authFailed = false;
    for (const [i, m] of msgs.entries()) {
      const res = results[i] ?? { ok: false, retry: true, error: 'No answer from the provider' };
      await d.admin.rpc('email_record_result', { p_id: m.id, p_ok: res.ok, p_provider_id: res.providerId ?? null, p_subject: meta.get(m.id) ?? null, p_error: res.error ?? null, p_retry: !!res.retry });
      if (res.ok) out.sent++; else out.failed++;
      if (res.authFailed) authFailed = true;
    }
    if (authFailed) { await d.admin.from('email_connections').update({ status: 'needs_attention', status_detail: 'The email provider rejected the API key or sender. Update it in Email settings.' }).eq('id', c.id); break; }
  }
  await d.admin.rpc('email_finish_campaigns', { p_project: projectId });
  return out;
}

async function ownCampaign(d: EmailDeps, userId: string, campaignId: string) {
  const { data } = await d.admin.from('email_campaigns').select('id,project_id,user_id,name,subject,body,button_text,button_url,audience,status').eq('id', campaignId).eq('user_id', userId).maybeSingle();
  if (!data) throw new ServiceError('not_found', 'Campaign not found', 404);
  return data as { id: string; project_id: string; name: string; subject: string; body: string; button_text: string | null; button_url: string | null; audience: string; status: string };
}
async function progress(d: EmailDeps, campaignId: string) {
  const { data: c } = await d.admin.from('email_campaigns').select('status,total_recipients').eq('id', campaignId).maybeSingle();
  const { count } = await d.admin.from('message_logs').select('id', { count: 'exact', head: true }).eq('campaign_id', campaignId).in('status', ['queued', 'sending']);
  return { status: (c as { status: string } | null)?.status ?? 'unknown', total: (c as { total_recipients: number } | null)?.total_recipients ?? 0, remaining: count ?? 0 };
}
/** Checks a campaign is safe to send. Returns the connection. */
async function preflight(d: EmailDeps, camp: { project_id: string; subject: string; body: string; button_text: string | null; button_url: string | null }) {
  const c = await loadConn(d.admin, camp.project_id);
  if (!ready(c)) throw bad('Connect your email provider first (Email settings).');
  if (!c.postal_address) throw bad('Add your business postal address in Email settings. Promotional emails must show it.');
  if (!camp.subject.trim() || !camp.body.trim()) throw bad('Add a subject and a message first.');
  const unknown = unknownVariables(camp.subject, camp.body, camp.button_text, camp.button_url);
  if (unknown.length) throw bad(`These variables are not recognised: ${unknown.map((u) => `{{${u}}}`).join(', ')}. Check the spelling.`);
  return c;
}
export async function startCampaign(d: EmailDeps, userId: string, v: { campaignId: string }, budgetMs = 40_000) {
  const camp = await ownCampaign(d, userId, v.campaignId);
  if (camp.status !== 'draft' && camp.status !== 'scheduled') throw bad('This campaign has already been sent or is sending.', 409);
  await preflight(d, camp);
  const ids = await d.audience(camp.project_id, camp.audience);
  if (ids.length > 50_000) throw bad('This audience is larger than one campaign can send. Use a smaller segment.');
  const { data, error } = await d.admin.rpc('email_queue_campaign', { p_campaign: camp.id, p_customers: ids });
  if (error) throw new ServiceError('internal', error.message.includes('already') ? 'This campaign has already been sent or is sending.' : 'Could not start the campaign', error.message.includes('already') ? 409 : 500);
  const q = data as { queued: number; skipped: number };
  if (q.queued > 0) await processQueue(d, camp.project_id, { campaignId: camp.id, kind: 'promotional', limit: 100, deadline: Date.now() + budgetMs });
  return { queued: q.queued, skipped: q.skipped, ...(await progress(d, camp.id)) };
}
export async function continueCampaign(d: EmailDeps, userId: string, v: { campaignId: string }, budgetMs = 40_000) {
  const camp = await ownCampaign(d, userId, v.campaignId);
  if (camp.status === 'sending') { await processQueue(d, camp.project_id, { campaignId: camp.id, kind: 'promotional', limit: 500, deadline: Date.now() + budgetMs }); }
  return progress(d, camp.id);
}
export async function cancelCampaign(d: EmailDeps, userId: string, v: { campaignId: string }) {
  const camp = await ownCampaign(d, userId, v.campaignId);
  const { data } = await d.admin.rpc('email_cancel_campaign', { p_campaign: camp.id });
  return { cancelledMessages: Number(data ?? 0) };
}

/** Order emails for one WooCommerce order. Never throws: an email problem must not fail the order webhook. */
export async function queueOrderEmails(d: EmailDeps, projectId: string, order: Record<string, unknown>, currency: string): Promise<{ queued: number }> {
  try {
    const c = await loadConn(d.admin, projectId); if (!ready(c)) return { queued: 0 };
    const store = await storeInfo(d, projectId);
    const emails = txEmailsFor(order, { storeName: store.name, currency, cartUrl: store.cartUrl, now: nowOf(d).getTime() });
    if (emails.length === 0) return { queued: 0 };
    const { data: tpls } = await d.admin.from('email_templates').select('event').eq('project_id', projectId).eq('kind', 'transactional').eq('enabled', true).in('event', [...new Set(emails.map((e) => e.event))]);
    const on = new Set((tpls ?? []).map((t) => (t as { event: string }).event));
    const { data: ord } = await d.admin.from('orders').select('customer_id').eq('project_id', projectId).eq('external_id', String(order.id)).limit(1).maybeSingle();
    let queued = 0;
    for (const e of emails.filter((x) => on.has(x.event))) {
      const { data } = await d.admin.rpc('email_queue_tx', { p_project: projectId, p_customer: (ord as { customer_id?: string } | null)?.customer_id ?? null, p_to: e.to, p_event: e.event, p_key: e.key, p_vars: e.vars });
      if (data) queued++;
    }
    if (queued) await processQueue(d, projectId, { kind: 'transactional', limit: 10, deadline: Date.now() + 10_000 });
    return { queued };
  } catch (e) { console.error('[email] order emails failed:', (e as Error).message); return { queued: 0 }; }
}

/** Resend delivery events (signed with Svix). */
export async function handleResendWebhook(d: EmailDeps, connectionId: string, raw: string, h: { id: string | null; timestamp: string | null; signature: string | null }): Promise<{ status: number; body: Record<string, unknown> }> {
  const { data } = await d.admin.from('email_connections').select('id,project_id,webhook_secret_enc').eq('id', connectionId).maybeSingle();
  const c = data as { id: string; project_id: string; webhook_secret_enc: string | null } | null;
  if (!c || !c.webhook_secret_enc) return { status: 404, body: { ok: false } };
  let secret: string; try { secret = decryptJson<{ secret: string }>(c.webhook_secret_enc, d.keys, hookAad(c.id)).value.secret; } catch { return { status: 500, body: { ok: false } }; }
  if (!verifySvix(raw, h, secret, nowOf(d).getTime())) return { status: 401, body: { ok: false } };
  const { data: okRate } = await d.admin.rpc('rate_limit_hit', { p_key: `emailhook:${c.id}`, p_limit: 1200, p_window_seconds: 60 });
  if (!okRate) return { status: 429, body: { ok: false } };
  let ev: ReturnType<typeof mapResendEvent> = null; try { ev = mapResendEvent(JSON.parse(raw)); } catch { /* not JSON */ }
  if (!ev) return { status: 200, body: { ok: true, ignored: true } };
  const { data: res, error } = await d.admin.rpc('email_apply_event', { p_project: c.project_id, p_provider_id: ev.providerId, p_type: ev.type, p_at: ev.at, p_hard: ev.hard });
  if (error) return { status: 500, body: { ok: false } };
  return { status: 200, body: { ok: true, result: res } };
}

/** The unsubscribe link. `confirm` false only looks (so email scanners that open links change nothing). */
export async function unsubscribeByToken(d: EmailDeps, token: string, confirm: boolean): Promise<{ valid: boolean; storeName?: string; already?: boolean; done?: boolean }> {
  const t = readUnsubToken(token, d.keys); if (!t) return { valid: false };
  const { data: p } = await d.admin.from('projects').select('name').eq('id', t.projectId).maybeSingle();
  const { data: cu } = await d.admin.from('customers').select('email_marketing_consent').eq('id', t.customerId).eq('project_id', t.projectId).maybeSingle();
  if (!p || !cu) return { valid: false };
  const storeName = (p as { name: string }).name, already = (cu as { email_marketing_consent: string }).email_marketing_consent === 'unsubscribed';
  if (!confirm || already) return { valid: true, storeName, already };
  await d.admin.rpc('email_unsubscribe', { p_project: t.projectId, p_customer: t.customerId, p_source: 'unsubscribe link' });
  return { valid: true, storeName, done: true };
}

/** Called by the scheduled job: start campaigns that are due, keep sending campaigns going, and retry queued order emails. */
export async function runDueEmail(d: EmailDeps, deadline: number) {
  const out = { started: 0, errors: 0 };
  const { data: due } = await d.admin.from('email_campaigns').select('id,user_id').eq('status', 'scheduled').lte('scheduled_at', nowOf(d).toISOString()).limit(20);
  for (const c of (due ?? []) as { id: string; user_id: string }[]) {
    if (Date.now() > deadline - 5000) break;
    try { await startCampaign(d, c.user_id, { campaignId: c.id }, Math.max(2000, deadline - Date.now() - 3000)); out.started++; } catch (e) { out.errors++; console.error('[email] scheduled campaign failed:', (e as Error).message); await d.admin.from('email_campaigns').update({ status: 'failed', finished_at: nowOf(d).toISOString() }).eq('id', c.id); }
  }
  const { data: busy } = await d.admin.from('message_logs').select('project_id').in('status', ['queued', 'sending']).limit(200);
  for (const pid of [...new Set(((busy ?? []) as { project_id: string }[]).map((r) => r.project_id))]) {
    if (Date.now() > deadline - 3000) break;
    try { await processQueue(d, pid, { limit: 200, deadline: deadline - 2000 }); } catch (e) { out.errors++; console.error('[email] queue failed:', (e as Error).message); }
  }
  return out;
}
