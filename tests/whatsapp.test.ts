// WhatsApp: Meta Cloud API adapter, template parsing, webhook signatures and parsing, and the service flows (against a fake database and provider).
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { cleanParam, describeTemplate, fillBody, metaProvider, type MetaTemplate, type WaOut, type WaProvider, type WaSendResult } from '../src/lib/whatsapp/provider.ts';
import { parseMetaPayload, signMeta, verifyHandshake, verifyMetaSignature } from '../src/lib/whatsapp/webhook.ts';
import { connectWhatsapp, handleWhatsappWebhook, processQueue, queueOrderWhatsapp, saveRule, startCampaign, syncTemplates, whatsappHandshake, type WaDeps } from '../src/lib/whatsapp/service.ts';
import { aadFor, decryptJson, encryptJson } from '../src/lib/integrations/crypto.ts';

const ring = { current: randomBytes(32) };
const P = '11111111-0000-0000-0000-00000000000a', U = 'aaaaaaaa-0000-0000-0000-00000000000a', C = 'c1000000-0000-0000-0000-000000000001';

// ---- adapter
{
  const calls: { url: string; init: { method?: string; headers?: Record<string, string>; body?: string } }[] = [];
  const mk = (status: number, json: unknown) => metaProvider({ accessToken: 'tok', phoneNumberId: '555', wabaId: '777' }, async (url, init) => { calls.push({ url, init: init ?? {} }); return { status, json: async () => json }; });
  const ok = await mk(200, { messages: [{ id: 'wamid.1' }] }).send({ to: '+923001234567', kind: 'template', template: { name: 'order_update', language: 'en', params: ['Ayesha', '1042'] } });
  assert.deepEqual(ok, { ok: true, providerId: 'wamid.1' });
  const sent = JSON.parse(calls[0].init.body!);
  assert.equal(sent.to, '923001234567', 'no plus sign'); assert.equal(sent.type, 'template'); assert.deepEqual(sent.template.components[0].parameters, [{ type: 'text', text: 'Ayesha' }, { type: 'text', text: '1042' }]);
  assert.equal(calls[0].init.headers!.authorization, 'Bearer tok'); assert.ok(calls[0].url.endsWith('/555/messages'));
  const noParams = await mk(200, { messages: [{ id: 'w2' }] }).send({ to: '+923001234567', kind: 'template', template: { name: 'hello', language: 'en', params: [] } });
  assert.ok(noParams.ok); assert.equal(JSON.parse(calls[1].init.body!).template.components, undefined, 'no components when there are no variables');
  await mk(200, { messages: [{ id: 'w3' }] }).send({ to: '+923001234567', kind: 'text', text: 'It ships today' }); assert.equal(JSON.parse(calls[2].init.body!).text.body, 'It ships today');
  assert.deepEqual(await mk(400, { error: { code: 190, message: 'expired' } }).send({ to: '+923001234567', kind: 'text', text: 'x' }).then((r) => [r.ok, r.authFailed]), [false, true], 'bad token');
  assert.equal((await mk(429, { error: { code: 130429 } }).send({ to: '+923001234567', kind: 'text', text: 'x' })).retry, true, 'rate limit is retried');
  assert.equal((await mk(500, {}).send({ to: '+923001234567', kind: 'text', text: 'x' })).retry, true, 'server error is retried');
  const r131026 = await mk(400, { error: { code: 131026, message: 'Undeliverable', error_data: { details: 'not on WhatsApp' } } }).send({ to: '+923001234567', kind: 'text', text: 'x' });
  assert.equal(r131026.retry, undefined); assert.equal(r131026.code, '131026'); assert.match(r131026.error!, /not on WhatsApp/);
  const lost = await metaProvider({ accessToken: 't', phoneNumberId: '5', wabaId: '7' }, async () => { throw new Error('socket'); }).send({ to: '+923001234567', kind: 'text', text: 'x' });
  assert.equal(lost.ok, false); assert.notEqual(lost.retry, true, 'a timeout is never retried: it could send twice');
  const v = await metaProvider({ accessToken: 't', phoneNumberId: '5', wabaId: '7' }, async (u) => ({ status: 200, json: async () => (u.includes('/5?') ? { display_phone_number: '+92 300 1234567', verified_name: 'Shop', quality_rating: 'GREEN' } : { name: 'WABA' }) })).verify();
  assert.deepEqual([v.ok, v.displayPhone, v.quality], [true, '+92 300 1234567', 'GREEN']);
  assert.equal((await mk(401, { error: { code: 190 } }).verify()).ok, false);
  let page = 0;
  const lt = await metaProvider({ accessToken: 't', phoneNumberId: '5', wabaId: '7' }, async (url) => { page++; return { status: 200, json: async () => (page === 1 ? { data: [{ id: '1', name: 'a', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [] }], paging: { next: 'https://graph.facebook.com/v21.0/7/message_templates?after=x' } } : { data: [{ id: '2', name: 'b', language: 'en', category: 'MARKETING', status: 'PENDING', components: [] }] }) }; }).listTemplates();
  assert.ok(lt.ok && lt.templates.length === 2, 'templates are read page by page');
  assert.equal((await metaProvider({ accessToken: 't', phoneNumberId: '5', wabaId: '7' }, async (url) => ({ status: 200, json: async () => ({ data: [], paging: { next: 'https://evil.example/steal' } }) })).listTemplates()).ok, true, 'a foreign paging URL is never followed');
}

// ---- templates
{
  const t = (over: Partial<MetaTemplate>): MetaTemplate => ({ id: '1', name: 'x', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hi {{1}}, order {{2}} is {{1}}' }], ...over });
  assert.deepEqual(describeTemplate(t({})), { body: 'Hi {{1}}, order {{2}} is {{1}}', paramCount: 2, supported: true, reason: null, buttons: [] });
  assert.equal(describeTemplate(t({ components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Hi' }] })).supported, false, 'media header');
  assert.equal(describeTemplate(t({ components: [{ type: 'BODY', text: 'Hi' }, { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x.example/{{1}}' }] }] })).supported, false, 'button variable');
  assert.equal(describeTemplate(t({ components: [{ type: 'BODY', text: 'Hi' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }, { type: 'URL', url: 'https://x.example' }] }] })).supported, true, 'plain buttons are fine');
  assert.equal(describeTemplate(t({ components: [{ type: 'BODY', text: 'Hi {{name}}' }] })).supported, false, 'named variables');
  assert.equal(describeTemplate(t({ category: 'AUTHENTICATION' })).supported, false);
  assert.equal(describeTemplate(t({ components: [] })).supported, false, 'no body');
  assert.equal(fillBody('Hi {{1}}, order {{2}}', ['Ayesha', '7']), 'Hi Ayesha, order 7');
  assert.equal(cleanParam('Line one\nline   two\t'), 'Line one line two'); assert.equal(cleanParam('   '), '-'); assert.equal(cleanParam('x'.repeat(2000)).length, 1000);
}

// ---- webhook
{
  const secret = 'abcdef0123456789abcdef', raw = '{"a":1}', sig = signMeta(raw, secret);
  assert.equal(sig, 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'));
  assert.ok(verifyMetaSignature(raw, sig, secret)); assert.ok(!verifyMetaSignature(raw + ' ', sig, secret)); assert.ok(!verifyMetaSignature(raw, sig, 'other'));
  assert.ok(!verifyMetaSignature(raw, null, secret)); assert.ok(!verifyMetaSignature(raw, 'sha256=zz', secret)); assert.ok(!verifyMetaSignature(raw, sig.slice(7), secret), 'prefix required');
  assert.equal(verifyHandshake({ mode: 'subscribe', token: 'tok', challenge: '12345' }, 'tok'), '12345');
  assert.equal(verifyHandshake({ mode: 'subscribe', token: 'bad', challenge: '12345' }, 'tok'), null);
  assert.equal(verifyHandshake({ mode: 'subscribe', token: 'tok', challenge: '<script>' }, 'tok'), null, 'the challenge is echoed only if harmless');
  assert.equal(verifyHandshake({ mode: 'unsubscribe', token: 'tok', challenge: '1' }, 'tok'), null);
  const body = { object: 'whatsapp_business_account', entry: [{ id: '777', changes: [
    { field: 'messages', value: { metadata: { phone_number_id: '555' }, statuses: [{ id: 'wamid.1', status: 'delivered', timestamp: '1780000000' }, { id: 'wamid.2', status: 'failed', timestamp: '1780000001', errors: [{ code: 131050, title: 'opt out', error_data: { details: 'User stopped marketing' } }] }, { id: 'wamid.3', status: 'weird' }],
      messages: [{ id: 'wamid.in1', from: '923001234567', timestamp: '1780000002', type: 'text', text: { body: 'STOP' } }, { id: 'wamid.in2', from: '923001234567', type: 'image', image: { id: 'm' } }, { id: 'bad', from: 'abc', type: 'text', text: { body: 'x' } }, { id: 'wamid.in3', from: '923001234567', type: 'interactive', interactive: { button_reply: { title: 'Yes' } } }] } },
    { field: 'messages', value: { metadata: { phone_number_id: '999' }, messages: [{ id: 'other', from: '923001234567', type: 'text', text: { body: 'not ours' } }] } },
    { field: 'message_template_status_update', value: { event: 'REJECTED', message_template_id: 321, reason: 'INVALID_FORMAT' } }] }] };
  const p = parseMetaPayload(body, '555');
  assert.deepEqual(p.statuses.map((s) => [s.id, s.status, s.code]), [['wamid.1', 'delivered', null], ['wamid.2', 'failed', '131050']]);
  assert.equal(p.statuses[1].error, 'User stopped marketing');
  assert.deepEqual(p.inbound.map((m) => [m.id, m.phone, m.body]), [['wamid.in1', '+923001234567', 'STOP'], ['wamid.in2', '+923001234567', '[image message]'], ['wamid.in3', '+923001234567', 'Yes']], 'media is a label, bad numbers and other phone numbers are ignored');
  assert.deepEqual(p.templates, [{ metaId: '321', status: 'REJECTED', reason: 'INVALID_FORMAT' }]);
  assert.deepEqual(parseMetaPayload({ object: 'page' }, '555'), { statuses: [], inbound: [], templates: [] }); assert.deepEqual(parseMetaPayload(null, '555'), { statuses: [], inbound: [], templates: [] });
}

// ---- service flows
type Row = Record<string, unknown>;
function fake(seed: Record<string, Row[]> = {}) {
  const db: Record<string, Row[]> = { projects: [{ id: P, user_id: U, name: 'Shop A' }], integrations: [{ project_id: P, provider: 'woocommerce', status: 'connected', external_account_id: 'shop.example', config: {} }], ...seed };
  const rpcLog: { name: string; args: Row }[] = [], rpcOut: Record<string, (a: Row) => unknown> = {};
  const q = (t: string) => {
    const filters: ((r: Row) => boolean)[] = []; let patch: Row | null = null, ins: Row[] | null = null, up: { rows: Row[]; key: string[] } | null = null, del = false;
    const run = () => { const rows = (db[t] ??= []);
      if (ins) { rows.push(...ins); return { data: null, error: null, count: null }; }
      if (up) { for (const r of up.rows) { const hit = rows.find((x) => up!.key.every((k) => x[k] === r[k])); if (hit) Object.assign(hit, r); else rows.push({ ...r, id: r.id ?? `id-${rows.length + 1}` }); } return { data: null, error: null, count: null }; }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (del) { db[t] = rows.filter((r) => !hit.includes(r)); return { data: null, error: null, count: null }; }
      if (patch) { hit.forEach((r) => Object.assign(r, patch)); return { data: null, error: null, count: null }; }
      return { data: hit, error: null, count: hit.length }; };
    const api: Record<string, unknown> = {
      select: () => api, eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return api; }, neq: (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return api; }, in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return api; },
      lte: () => api, limit: () => api, insert: (r: Row | Row[]) => { ins = Array.isArray(r) ? r : [r]; return api; }, update: (p: Row) => { patch = p; return api; }, delete: () => { del = true; return api; },
      upsert: (r: Row | Row[], o: { onConflict: string }) => { up = { rows: Array.isArray(r) ? r : [r], key: o.onConflict.split(',') }; return api; },
      maybeSingle: async () => ({ data: (run().data as Row[])[0] ?? null, error: null }), then: (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res),
    };
    return api;
  };
  const admin = { from: q, rpc: async (name: string, args: Row) => { rpcLog.push({ name, args }); const f = rpcOut[name]; return { data: f ? f(args) : null, error: null }; } };
  return { db, admin: admin as never, rpcLog, rpcOut };
}
const prov = (log: WaOut[], result?: (m: WaOut) => WaSendResult, extra: Partial<WaProvider> = {}): WaProvider => ({
  verify: async () => ({ ok: true, detail: 'Connected', displayPhone: '+92 300 1234567', verifiedName: 'Shop' }), listTemplates: async () => ({ ok: true, templates: [] }),
  send: async (m) => { log.push(m); return result?.(m) ?? { ok: true, providerId: 'wamid.' + log.length }; }, ...extra });
const deps = (f: ReturnType<typeof fake>, p: WaProvider, audience: string[] = []): WaDeps => ({ admin: f.admin, keys: ring, baseUrl: 'https://app.example', audience: async () => audience, provider: () => p, now: () => new Date('2026-12-03T12:00:00Z') });
const conn = (over: Row = {}): Row => ({ id: 'conn-1', user_id: U, project_id: P, waba_id: '777', phone_number_id: '555', access_token_enc: encryptJson({ token: 'EAAx'.repeat(8) }, ring.current, aadFor('wa-token:conn-1')), app_secret_enc: encryptJson({ secret: 'abcdef0123456789abcdef' }, ring.current, aadFor('wa-secret:conn-1')), verify_token_enc: encryptJson({ token: 'vt' }, ring.current, aadFor('wa-verify:conn-1')), tx_optin_confirmed: false, status: 'connected', ...over });
const tpl = (over: Row = {}): Row => ({ id: 't1', project_id: P, name: 'order_update', language: 'en', category: 'UTILITY', status: 'APPROVED', body: 'Hi {{1}}, order {{2}} update', param_count: 2, supported: true, ...over });

{ // connect: secrets are encrypted, the verify token appears once
  const f = fake(), log: WaOut[] = [];
  const r = await connectWhatsapp(deps(f, prov(log)), U, { projectId: P, wabaId: '77777', phoneNumberId: '55555', accessToken: 'EAAxxxxxxxxxxxxxxxxxxxxxxxx', appSecret: 'abcdef0123456789abcdef', txOptin: false });
  assert.match(r.verifyToken!, /^[0-9a-f]{48}$/); assert.equal(r.displayPhone, '+92 300 1234567');
  const row = f.db.whatsapp_connections[0];
  assert.ok(!JSON.stringify(row).includes('EAAxxxx') && !JSON.stringify(row).includes('abcdef0123456789abcdef'), 'nothing is stored in plain text');
  assert.equal(decryptJson<{ token: string }>(row.access_token_enc as string, ring, aadFor(`wa-token:${row.id}`)).value.token, 'EAAxxxxxxxxxxxxxxxxxxxxxxxx');
  const r2 = await connectWhatsapp(deps(f, prov(log)), U, { projectId: P, wabaId: '77777', phoneNumberId: '55555' });
  assert.equal(r2.verifyToken, null, 'the verify token is not shown again; the stored credentials are reused');
  await assert.rejects(connectWhatsapp(deps(fake(), prov(log)), U, { projectId: P, wabaId: 'abc', phoneNumberId: '555', accessToken: 'x'.repeat(30), appSecret: 'abcdef0123456789abcdef' }), /Business Account ID/);
  await assert.rejects(connectWhatsapp(deps(fake(), prov(log)), U, { projectId: P, wabaId: '77777', phoneNumberId: '55555', accessToken: 'x'.repeat(30) }), /App Secret/);
  await assert.rejects(connectWhatsapp(deps(fake(), prov(log, undefined, { verify: async () => ({ ok: false, detail: 'WhatsApp rejected the access token.' }) })), U, { projectId: P, wabaId: '77777', phoneNumberId: '55555', accessToken: 'x'.repeat(30), appSecret: 'abcdef0123456789abcdef' }), /rejected the access token/);
  await assert.rejects(connectWhatsapp(deps(fake(), prov(log)), 'someone-else', { projectId: P, wabaId: '77777', phoneNumberId: '55555', accessToken: 'x'.repeat(30), appSecret: 'abcdef0123456789abcdef' }), /not found/);
}
{ // sync
  const f = fake({ whatsapp_connections: [conn()], whatsapp_templates: [{ id: 'old', project_id: P, name: 'gone', language: 'en' }] });
  const p = prov([], undefined, { listTemplates: async () => ({ ok: true, templates: [{ id: '9', name: 'order_update', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hi {{1}}' }] }, { id: '10', name: 'promo', language: 'en', category: 'MARKETING', status: 'PENDING', components: [{ type: 'HEADER', format: 'VIDEO' }, { type: 'BODY', text: 'x' }] }] }) });
  const r = await syncTemplates(deps(f, p), U, P);
  assert.deepEqual(r, { synced: 2, removed: 1, approved: 1 });
  assert.deepEqual(f.db.whatsapp_templates.map((t) => t.name).sort(), ['order_update', 'promo']); assert.equal(f.db.whatsapp_templates.find((t) => t.name === 'promo')!.supported, false);
  await assert.rejects(syncTemplates(deps(fake(), p), U, P), /Connect WhatsApp/);
}
{ // rules
  const f = fake({ whatsapp_connections: [conn()], whatsapp_templates: [tpl(), tpl({ id: 't2', status: 'PENDING', param_count: 0 }), tpl({ id: 't3', supported: false, param_count: 0 })] });
  const d = deps(f, prov([]));
  assert.deepEqual(await saveRule(d, U, { projectId: P, event: 'order_received', templateId: 't1', params: ['{{customer_name}}', '{{order_id}}'], enabled: true }), { saved: true });
  assert.equal(f.db.whatsapp_rules.length, 1);
  await assert.rejects(saveRule(d, U, { projectId: P, event: 'order_received', templateId: 't1', params: ['{{customer_name}}'], enabled: true }), /2 variables/);
  await assert.rejects(saveRule(d, U, { projectId: P, event: 'order_received', templateId: 't1', params: ['{{custmer_name}}', 'x'], enabled: true }), /not recognised/);
  await assert.rejects(saveRule(d, U, { projectId: P, event: 'order_received', templateId: 't2', params: [], enabled: true }), /not approved/);
  await assert.rejects(saveRule(d, U, { projectId: P, event: 'order_received', templateId: 't3', params: [], enabled: true }), /not supported/);
  await assert.rejects(saveRule(d, U, { projectId: P, event: 'nonsense', templateId: 't1', params: ['a', 'b'] }), /Unknown order event/);
  assert.deepEqual(await saveRule(d, U, { projectId: P, event: 'order_cancelled', templateId: 't2', params: [], enabled: false }), { saved: true }, 'a draft rule may point at a template that is not approved yet');
}
{ // processQueue: template variables rendered, history body filled, failures recorded
  const f = fake({ whatsapp_connections: [conn()], whatsapp_templates: [tpl()], whatsapp_rules: [{ project_id: P, event: 'order_received', template_id: 't1', params: ['{{customer_name}}', '#{{order_id}}\n{{order_total}}'], enabled: true }] });
  let n = 0; f.rpcOut.wa_claim_batch = () => (n++ === 0 ? [{ id: 'm1', kind: 'transactional', phone: '+923001234567', event: 'order_received', vars: { customer_name: 'Ayesha', order_id: '1042', order_total: 'Rs 4,500' }, campaign_id: null, template_id: 't1', body: '', customer_name: 'Ayesha' }, { id: 'm2', kind: 'service', phone: '+923001234567', event: null, vars: {}, campaign_id: null, template_id: null, body: 'It ships today', customer_name: 'Ayesha' }] : []);
  const log: WaOut[] = [];
  const r = await processQueue(deps(f, prov(log)), P, { limit: 10, deadline: Date.now() + 5000 });
  assert.deepEqual(r, { sent: 2, failed: 0 });
  assert.deepEqual(log[0].template, { name: 'order_update', language: 'en', params: ['Ayesha', '#1042 Rs 4,500'] }, 'line breaks are removed from variables');
  assert.deepEqual([log[1].kind, log[1].text], ['text', 'It ships today']);
  const rec = f.rpcLog.filter((x) => x.name === 'wa_record_result');
  assert.equal(rec[0].args.p_body, 'Hi Ayesha, order #1042 Rs 4,500 update', 'history shows what the customer saw'); assert.equal(rec[0].args.p_ok, true);
  assert.ok(f.rpcLog.some((x) => x.name === 'wa_finish_campaigns'));
  // refusal, rate limit, mismatch, auth
  const g = fake({ whatsapp_connections: [conn()], whatsapp_templates: [tpl()], whatsapp_rules: [{ project_id: P, event: 'order_received', template_id: 't1', params: ['{{customer_name}}', 'x'], enabled: true }, { project_id: P, event: 'order_completed', template_id: 't1', params: ['only one'], enabled: true }, { project_id: P, event: 'order_cancelled', template_id: 't1', params: ['a', 'b'], enabled: false }] });
  let k = 0; g.rpcOut.wa_claim_batch = () => (k++ === 0 ? ['order_received', 'order_completed', 'order_cancelled', 'order_received'].map((ev, i) => ({ id: 'x' + i, kind: 'transactional', phone: '+923001234567', event: ev, vars: {}, campaign_id: null, template_id: 't1', body: '', customer_name: 'A' })) : []);
  const results: WaSendResult[] = [{ ok: false, code: '131026', error: 'not on WhatsApp' }, { ok: false, retry: true, error: 'busy' }];
  const log2: WaOut[] = []; const r2 = await processQueue(deps(g, prov(log2, () => results.shift()!)), P, { limit: 10, deadline: Date.now() + 5000 });
  assert.equal(log2.length, 2, 'a rule with the wrong variable count, and a switched-off rule, are never sent'); assert.equal(r2.failed, 4);
  const rec2 = g.rpcLog.filter((x) => x.name === 'wa_record_result');
  assert.equal(rec2.find((x) => x.args.p_id === 'x0')!.args.p_error_code, '131026'); assert.equal(rec2.find((x) => x.args.p_id === 'x3')!.args.p_retry, true);
  assert.match(String(rec2.find((x) => x.args.p_id === 'x1')!.args.p_error), /no longer match/); assert.match(String(rec2.find((x) => x.args.p_id === 'x2')!.args.p_error), /switched off/);
  const h = fake({ whatsapp_connections: [conn()], whatsapp_templates: [tpl()], whatsapp_rules: [{ project_id: P, event: 'order_received', template_id: 't1', params: ['a', 'b'], enabled: true }] });
  let j = 0; h.rpcOut.wa_claim_batch = () => (j++ < 3 ? [{ id: 'y' + j, kind: 'transactional', phone: '+923001234567', event: 'order_received', vars: {}, campaign_id: null, template_id: 't1', body: '', customer_name: 'A' }] : []);
  await processQueue(deps(h, prov([], () => ({ ok: false, authFailed: true, error: 'token' }))), P, { limit: 10, deadline: Date.now() + 5000 });
  assert.equal(h.db.whatsapp_connections[0].status, 'needs_attention', 'a rejected token stops sending and asks for a new one'); assert.equal(j, 1, 'sending stops at once');
  const none = fake(); assert.equal(((await processQueue(deps(none, prov([])), P, { limit: 10, deadline: Date.now() + 1000 })) as { blocked?: boolean }).blocked, true); assert.equal(none.rpcLog.filter((x) => x.name === 'wa_claim_batch').length, 0);
}
{ // campaigns
  const camp = (over: Row = {}): Row => ({ id: 'k1', user_id: U, project_id: P, template_id: 't1', params: ['{{customer_name}}', 'x'], audience: 'all', status: 'draft', ...over });
  const base = (c: Row, t: Row = tpl(), cn: Row = conn()) => fake({ whatsapp_campaigns: [c], whatsapp_templates: [t], whatsapp_connections: [cn] });
  let f = base(camp(), tpl({ category: 'MARKETING' })); f.rpcOut.wa_queue_campaign = () => ({ queued: 0, skipped: 3 });
  const r = await startCampaign(deps(f, prov([]), ['a', 'b', 'c']), U, { campaignId: 'k1' }); assert.equal(r.queued, 0); assert.equal(r.skipped, 3);
  assert.deepEqual(f.rpcLog.find((x) => x.name === 'wa_queue_campaign')!.args.p_customers, ['a', 'b', 'c'], 'the audience is passed; consent is decided by the database');
  await assert.rejects(startCampaign(deps(base(camp(), tpl({ status: 'REJECTED' })), prov([])), U, { campaignId: 'k1' }), /not approved/);
  await assert.rejects(startCampaign(deps(base(camp(), tpl({ supported: false })), prov([])), U, { campaignId: 'k1' }), /not supported/);
  await assert.rejects(startCampaign(deps(base(camp({ params: ['one'] })), prov([])), U, { campaignId: 'k1' }), /2 variables/);
  await assert.rejects(startCampaign(deps(base(camp({ template_id: null })), prov([])), U, { campaignId: 'k1' }), /Choose an approved template/);
  await assert.rejects(startCampaign(deps(base(camp({ status: 'sent' })), prov([])), U, { campaignId: 'k1' }), /already/);
  await assert.rejects(startCampaign(deps(base(camp(), tpl(), conn({ status: 'needs_attention' })), prov([])), U, { campaignId: 'k1' }), /Connect WhatsApp/);
  await assert.rejects(startCampaign(deps(base(camp()), prov([])), 'someone-else', { campaignId: 'k1' }), /not found/, 'only the owner can send it');
  await assert.rejects(startCampaign(deps(base(camp(), tpl({ category: 'AUTHENTICATION' })), prov([])), U, { campaignId: 'k1' }), /Authentication/);
}
{ // webhook handling
  const secret = 'abcdef0123456789abcdef', f = fake({ whatsapp_connections: [conn()], whatsapp_templates: [{ id: 't9', project_id: P, meta_id: '321', status: 'APPROVED' }] }); f.rpcOut.rate_limit_hit = () => true; f.rpcOut.wa_apply_status = () => 'ok'; f.rpcOut.wa_record_inbound = () => ({ stored: true });
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '555' }, statuses: [{ id: 'wamid.1', status: 'read', timestamp: '1780000000' }], messages: [{ id: 'wamid.i', from: '923001234567', type: 'text', text: { body: 'Hello' } }] } }, { field: 'message_template_status_update', value: { event: 'REJECTED', message_template_id: '321', reason: 'INVALID_FORMAT' } }] }] });
  const d = deps(f, prov([]));
  assert.equal((await handleWhatsappWebhook(d, 'conn-1', body, 'sha256=' + '0'.repeat(64))).status, 401, 'a bad signature is refused');
  assert.equal((await handleWhatsappWebhook(d, 'conn-1', body, null)).status, 401);
  assert.equal(f.rpcLog.filter((x) => x.name === 'wa_apply_status' || x.name === 'wa_record_inbound').length, 0, 'nothing is written before the signature checks out');
  const ok = await handleWhatsappWebhook(d, 'conn-1', body, signMeta(body, secret));
  assert.deepEqual([ok.status, ok.body.statuses, ok.body.inbound], [200, 1, 1]);
  assert.equal(f.db.whatsapp_templates[0].status, 'REJECTED'); assert.equal(f.db.whatsapp_templates[0].rejected_reason, 'INVALID_FORMAT');
  assert.equal((await handleWhatsappWebhook(d, 'nope', body, signMeta(body, secret))).status, 404);
  const g = fake({ whatsapp_connections: [conn({ app_secret_enc: null })] }); assert.equal((await handleWhatsappWebhook(deps(g, prov([])), 'conn-1', body, signMeta(body, secret))).status, 404, 'no app secret, no webhook');
  const h = fake({ whatsapp_connections: [conn()] }); h.rpcOut.rate_limit_hit = () => false; assert.equal((await handleWhatsappWebhook(deps(h, prov([])), 'conn-1', body, signMeta(body, secret))).status, 429);
  assert.equal(await whatsappHandshake(d, 'conn-1', { mode: 'subscribe', token: 'vt', challenge: '4242' }), '4242'); assert.equal(await whatsappHandshake(d, 'conn-1', { mode: 'subscribe', token: 'wrong', challenge: '4242' }), null);
  assert.equal(await whatsappHandshake(d, 'missing', { mode: 'subscribe', token: 'vt', challenge: '4242' }), null);
}
{ // order notifications
  const now = new Date('2026-12-03T12:00:00Z').toISOString().replace('Z', '');
  const order = { id: 41, number: '41', status: 'processing', total: '4500', date_created_gmt: now, date_modified_gmt: now, billing: { first_name: 'Ayesha', last_name: 'Khan', phone: '0300 1234567', email: '' }, line_items: [{ name: 'Pendant' }] };
  const mk = (rules: Row[]) => fake({ whatsapp_connections: [conn()], whatsapp_rules: rules, orders: [{ project_id: P, external_id: '41', customer_id: C }] });
  const f = mk([{ project_id: P, event: 'order_received', template_id: 't1', enabled: true }, { project_id: P, event: 'order_processing', template_id: 't1', enabled: true }]); f.rpcOut.wa_queue_tx = () => 'new-id';
  const r = await queueOrderWhatsapp(deps(f, prov([])), P, order, 'PKR'); assert.equal(r.queued, 2, 'no email address is needed for WhatsApp');
  const calls = f.rpcLog.filter((x) => x.name === 'wa_queue_tx');
  assert.deepEqual(calls.map((c) => c.args.p_event).sort(), ['order_processing', 'order_received']); assert.equal(calls[0].args.p_phone, '+923001234567', 'the phone number is normalised'); assert.equal(calls[0].args.p_customer, C);
  assert.deepEqual(calls.map((c) => c.args.p_key).sort(), ['tx:41:order_processing', 'tx:41:order_received'], 'stable keys: the same event never sends twice');
  const only = mk([{ project_id: P, event: 'order_completed', template_id: 't1', enabled: true }]); assert.equal((await queueOrderWhatsapp(deps(only, prov([])), P, order, 'PKR')).queued, 0, 'no rule for these events: nothing happens');
  const none = fake(); assert.deepEqual(await queueOrderWhatsapp(deps(none, prov([])), P, order, 'PKR'), { queued: 0 }, 'not connected: nothing happens, no error');
  const old = mk([{ project_id: P, event: 'order_received', template_id: 't1', enabled: true }]); old.rpcOut.wa_queue_tx = () => 'x';
  assert.equal((await queueOrderWhatsapp(deps(old, prov([])), P, { ...order, date_created_gmt: '2026-10-01T00:00:00', date_modified_gmt: '2026-10-01T00:00:00', status: 'completed' }, 'PKR')).queued, 0, 'old orders are never messaged');
  const boom = mk([{ project_id: P, event: 'order_received', template_id: 't1', enabled: true }]); boom.rpcOut.wa_queue_tx = () => { throw new Error('db down'); };
  assert.deepEqual(await queueOrderWhatsapp(deps(boom, prov([])), P, order, 'PKR'), { queued: 0 }, 'an error never reaches the order webhook');
}
console.log('WhatsApp tests passed');
