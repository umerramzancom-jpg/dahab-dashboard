// Order confirmation: payload parsing, WhatsApp button payloads, answers (tap and manual), store write-back, settings validation.
import assert from 'node:assert/strict';
import { answerConfirmation, handleTaps, manualAnswer, parsePayload, saveSettings, startConfirmation, testWriteAccess, writeback, type ConfDeps, type WooWriter } from '../src/lib/confirmation/engine.ts';
import { WooError, createWooClient } from '../src/lib/integrations/woo-client.ts';
import { describeTemplate, metaProvider } from '../src/lib/whatsapp/provider.ts';
import { parseMetaPayload } from '../src/lib/whatsapp/webhook.ts';

const U = 'aaaaaaaa-0000-0000-0000-00000000000a', P = '11111111-0000-0000-0000-00000000000a', CF = 'cf000000-0000-0000-0000-000000000001', T = 'd1000000-0000-0000-0000-000000000001', CU = 'c1000000-0000-0000-0000-000000000001', O = 'b1000000-0000-0000-0000-000000000001';
const rejects = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as Error; } assert.fail('expected rejection'); };

// ---- payloads
assert.deepEqual(parsePayload(`cf:${CF}:y`), { id: CF, answer: 'yes' });
assert.deepEqual(parsePayload(`cf:${CF}:N`), { id: CF, answer: 'no' });
assert.equal(parsePayload(`cf:${CF}:x`)!.answer, 'other');
for (const b of [null, undefined, '', 'yes', `cf:${CF}`, `cf:${CF}:q`, 'cf:123:y', `xx:${CF}:y`, `cf:${CF}:y `]) assert.equal(parsePayload(b as string), null, String(b));

// ---- WhatsApp: the button payloads reach Meta, taps are parsed, template buttons are read
{
  const sent: Record<string, unknown>[] = [];
  const p = metaProvider({ accessToken: 't', phoneNumberId: '1', wabaId: '2' }, (async (_u: string, init: { body?: string }) => { sent.push(JSON.parse(init.body ?? '{}')); return { status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) }; }) as never);
  await p.send({ to: '+923001234567', kind: 'template', template: { name: 'confirm', language: 'en', params: ['Ayesha', '1001'], buttonPayloads: [`cf:${CF}:y`, `cf:${CF}:n`] } });
  const comps = ((sent[0].template as { components: Record<string, unknown>[] }).components);
  assert.deepEqual(comps.filter((c) => c.type === 'button'), [
    { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: `cf:${CF}:y` }] },
    { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: `cf:${CF}:n` }] }]);
  assert.equal(comps.find((c) => c.type === 'body') !== undefined, true);
  const hook = (m: Record<string, unknown>) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'PN' }, messages: [{ id: 'm1', from: '923001234567', timestamp: '1780000000', ...m }] } }] }] });
  assert.equal(parseMetaPayload(hook({ type: 'button', button: { payload: `cf:${CF}:y`, text: 'Confirm' } }), 'PN').inbound[0].payload, `cf:${CF}:y`);
  assert.equal(parseMetaPayload(hook({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: `cf:${CF}:n`, title: 'No' } } }), 'PN').inbound[0].payload, `cf:${CF}:n`);
  assert.equal(parseMetaPayload(hook({ type: 'text', text: { body: 'yes' } }), 'PN').inbound[0].payload, null, 'typed words carry no payload');
  const d = describeTemplate({ id: '1', name: 'c', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hi {{1}}' }, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Confirm' }, { type: 'QUICK_REPLY', text: 'Not confirmed' }] }] });
  assert.deepEqual(d.buttons, [{ type: 'QUICK_REPLY', text: 'Confirm' }, { type: 'QUICK_REPLY', text: 'Not confirmed' }]);
}

// ---- WooCommerce write client
{
  const calls: { url: string; method?: string; body?: string }[] = [];
  const mk = (status: number, body: unknown = { id: 7, status: 'cancelled' }) => createWooClient({ baseUrl: 'https://shop.example', key: 'ck', secret: 'cs', allowPrivate: true, sleep: async () => {},
    request: async (o: { url: string; method?: string; body?: string }) => { calls.push(o); return { status, body: JSON.stringify(body), headers: {} } as never; } } as never);
  const ok = await mk(200).updateOrderStatus(7, 'cancelled', 'note');
  assert.equal(ok.status, 'cancelled'); assert.equal(calls[0].method, 'POST'); assert.match(calls[0].url, /\/wc\/v3\/orders\/7/); assert.deepEqual(JSON.parse(calls[0].body!), { status: 'cancelled' });
  assert.ok(calls.length >= 2 && /orders\/7\/notes/.test(calls[1].url), 'a private note is added');
  for (const s of [401, 403]) { const e = await rejects(mk(s, { code: 'woocommerce_rest_cannot_edit' }).updateOrderStatus(7, 'cancelled')); assert.ok(e instanceof WooError && e.kind === 'forbidden', `read-only keys (${s}) say so`); assert.match(e.message, /Read\/Write/); }
  calls.length = 0; await mk(200, { id: 7 }).touchOrder(7); assert.deepEqual(JSON.parse(calls[0].body!), {}, 'the access test changes nothing');
}

// ---- engine against a fake database
type Row = Record<string, unknown>;
function fake(tables: Record<string, Row[]>, rpcs: Record<string, (a: Record<string, unknown>) => unknown> = {}) {
  const log: { name: string; args: Record<string, unknown> }[] = [];
  const from = (t: string) => { const f: [string, unknown][] = []; const q: Record<string, unknown> = {};
    const rows = () => (tables[t] ?? []).filter((r) => f.every(([k, v]) => r[k] === v));
    Object.assign(q, { select: () => q, eq: (k: string, v: unknown) => { f.push([k, v]); return q; }, not: () => q, limit: () => q, in: () => q,
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }), then: (res: (v: unknown) => unknown) => res({ data: rows(), error: null }),
      upsert: async (v: Row) => { const a = (tables[t] ??= []); const i = a.findIndex((r) => r.project_id === v.project_id); if (i >= 0) a[i] = v; else a.push(v); return { error: null }; } });
    return q; };
  const rpc = async (name: string, args: Record<string, unknown>) => { log.push({ name, args }); return { data: rpcs[name]?.(args) ?? null, error: null }; };
  return { admin: { from, rpc } as never, log };
}
const settings = (extra: Row = {}) => ({ project_id: P, enabled: true, template_id: T, params: ['{{customer_name}}', '{{order_id}}'], confirm_button: 0, decline_button: 1, ask_statuses: ['processing', 'on-hold'], confirmed_wc_status: 'processing', declined_wc_status: 'cancelled', writeback: true, no_reply_hours: 24, thank_you: true, ...extra });
const wa = { admin: null, keys: null, baseUrl: 'https://x', audience: async () => [] } as never;
const woo = (log: string[], fail?: Error): ConfDeps['woo'] => async () => ({ updateOrderStatus: async (id, st) => { if (fail) throw fail; log.push(`${id}:${st}`); return { status: st }; }, touchOrder: async (id) => { if (fail) throw fail; log.push(`touch:${id}`); } }) as WooWriter;
const deps = (f: ReturnType<typeof fake>, w = woo([])): ConfDeps => ({ admin: f.admin, wa: { ...wa, admin: f.admin }, woo: w });
const answerRpc = (over: Record<string, unknown> = {}) => (a: Record<string, unknown>) => ({ changed: true, status: a.p_answer === 'yes' ? 'confirmed' : 'declined', writeback: a.p_writeback, note: null, ...over });
const base = (over: Record<string, unknown> = {}, tb: Record<string, Row[]> = {}) => fake({ order_confirmations: [{ id: CF, project_id: P, customer_id: CU, order_id: O, user_id: U, status: 'pending', wc_status: 'processing', wc_sync: 'pending' }], confirmation_settings: [settings()], orders: [{ id: O, external_id: '1001', integration_id: 'i1' }], ...tb },
  { confirmation_answer: answerRpc(over), confirmation_wc_result: () => ({}), wa_queue_reply: () => ({}) });

// a tap from the customer: order moves, store updated, thank-you queued
{
  const f = base(), calls: string[] = [];
  const r = await answerConfirmation(deps(f, woo(calls)), { id: CF, answer: 'yes', source: 'whatsapp', phone: '+923001234567' });
  assert.equal(r.changed, true);
  const a = f.log.find((x) => x.name === 'confirmation_answer')!.args; assert.equal(a.p_wc_status, 'processing'); assert.equal(a.p_writeback, true); assert.equal(a.p_phone, '+923001234567');
  assert.deepEqual(calls, ['1001:processing'], 'the store is told');
  assert.ok(f.log.some((x) => x.name === 'confirmation_wc_result' && x.args.p_ok === true));
  assert.equal(f.log.find((x) => x.name === 'wa_queue_reply')!.args.p_key, `ack:${CF}`);
  const d = base(); await answerConfirmation(deps(d, woo([])), { id: CF, answer: 'no', source: 'whatsapp', phone: '+92' }); assert.equal(d.log.find((x) => x.name === 'confirmation_answer')!.args.p_wc_status, 'cancelled');
}
// a failed store update is recorded, never lost, and the Andaza answer stands
{
  const f = base(), r = await answerConfirmation(deps(f, woo([], new WooError('forbidden', 'These API keys cannot change orders.'))), { id: CF, answer: 'yes', source: 'whatsapp', phone: '+92' });
  assert.equal(r.changed, true); const fail = f.log.find((x) => x.name === 'confirmation_wc_result')!.args; assert.equal(fail.p_ok, false); assert.match(String(fail.p_error), /cannot change orders/);
}
// no change (wrong phone, late tap, already answered): nothing is written to the store and no thank-you goes out
for (const reason of ['phone_mismatch', 'already_confirmed', 'not_open']) {
  const f = fake({ order_confirmations: [{ id: CF, project_id: P, customer_id: CU }], confirmation_settings: [settings()] }, { confirmation_answer: () => ({ changed: false, reason }) }), calls: string[] = [];
  const r = await answerConfirmation(deps(f, woo(calls)), { id: CF, answer: 'yes', source: 'whatsapp', phone: '+92' });
  assert.deepEqual([r.changed, r.reason, calls.length, f.log.some((x) => x.name === 'wa_queue_reply')], [false, reason, 0, false]);
}
// an order that already moved on keeps its status: the note suppresses thank-you and the store call
{ const f = base({ writeback: false, note: 'The order had already shipped.' }), calls: string[] = []; await answerConfirmation(deps(f, woo(calls)), { id: CF, answer: 'no', source: 'whatsapp', phone: '+92' }); assert.equal(calls.length, 0); assert.equal(f.log.some((x) => x.name === 'wa_queue_reply'), false); }
// an unknown or malformed question is ignored
assert.equal((await answerConfirmation(deps(base()), { id: 'nope', answer: 'yes', source: 'whatsapp' })).reason, 'not_found');
assert.equal((await answerConfirmation(deps(fake({ order_confirmations: [] })), { id: CF, answer: 'yes', source: 'whatsapp' })).reason, 'not_found');
// taps: only our payloads count; the "other" button and foreign payloads are ignored
{ const f = base(); const r = await handleTaps(deps(f), [{ phone: '+92', payload: 'something else' }, { phone: '+92', payload: `cf:${CF}:x` }, { phone: '+92', payload: `cf:${CF}:y` }]); assert.equal(r.handled, 1); assert.equal(f.log.filter((x) => x.name === 'confirmation_answer').length, 1); }
// write-back is idempotent: an already synced question is not sent again; a non-store order fails with a clear message
{ const calls: string[] = []; const f = base({}, { order_confirmations: [{ id: CF, order_id: O, status: 'confirmed', wc_status: 'processing', wc_sync: 'done' }] }); assert.equal((await writeback(deps(f, woo(calls)), CF)).ok, true); assert.equal(calls.length, 0);
  const g = fake({ order_confirmations: [{ id: CF, order_id: O, status: 'confirmed', wc_status: 'processing', wc_sync: 'pending' }], orders: [{ id: O, external_id: null, integration_id: null }] }, { confirmation_wc_result: () => ({}) });
  const r = await writeback(deps(g), CF); assert.equal(r.ok, false); assert.match(r.error!, /did not come from the connected store/); }

// ---- starting a question
{
  const order = (x: Row = {}) => ({ id: 1001, number: '1001', status: 'on-hold', currency: 'PKR', date_created_gmt: new Date().toISOString().slice(0, 19), total: '4500', payment_method: 'cod', billing: { first_name: 'Ayesha', phone: '0300 1234567' }, line_items: [{ name: 'Gold ring', quantity: 1, total: '4500' }], ...x });
  const mk = (s: Row | null, o: Row | null = { id: O, customer_id: CU, status: 'pending' }) => fake({ confirmation_settings: s ? [s] : [], projects: [{ id: P, name: 'Shop' }], orders: o ? [{ ...o, project_id: P, external_id: '1001' }] : [] },
    { confirmation_start: () => ({ id: CF, reason: null }), wa_queue_automation: () => ({ queued: true, skip_reason: null }) });
  const run = async (f: ReturnType<typeof fake>, ord: Row) => startConfirmation(deps(f), P, ord, 'PKR');
  const f1 = mk(settings()); const r1 = await run(f1, order());
  assert.equal(r1.started, true); const q = f1.log.find((x) => x.name === 'wa_queue_automation')!.args; assert.equal(q.p_kind, 'transactional'); assert.equal(q.p_key, `confirm:${O}`); assert.equal((q.p_vars as Row)._confirm, CF);
  assert.equal((await run(mk(null), order())).reason, 'off'); assert.equal((await run(mk(settings({ enabled: false })), order())).reason, 'off');
  assert.equal((await run(mk(settings()), order({ status: 'completed' }))).reason, 'status');
  assert.equal((await run(mk(settings()), order({ date_paid_gmt: '2026-12-03T10:00:00' }))).reason, 'paid_online', 'orders paid online are never asked');
  assert.equal((await run(mk(settings()), order({ date_created_gmt: '2026-01-01T00:00:00' }))).reason, 'old', 'an old order from a sync is not asked');
  assert.equal((await run(mk(settings(), { id: O, customer_id: null, status: 'pending' }), order())).reason, 'no_customer');
  assert.equal((await run(mk(settings(), { id: O, customer_id: CU, status: 'shipped' }), order())).reason, 'order_moved_on');
  const dup = mk(settings()); dup.admin = { ...(dup.admin as object), rpc: async () => ({ data: { id: null, reason: 'duplicate' }, error: null }) } as never; assert.equal((await run(dup, order())).reason, 'duplicate');
  const boom = mk(settings()); (boom.admin as { rpc: unknown }).rpc = async () => { throw new Error('db down'); }; assert.equal((await run(boom, order())).started, false, 'a failure never breaks the order webhook');
}

// ---- owner actions and settings validation
{
  const tpl = (buttons: { type: string; text: string }[], x: Row = {}) => ({ id: T, project_id: P, status: 'APPROVED', supported: true, param_count: 2, buttons, ...x });
  const two = [{ type: 'QUICK_REPLY', text: 'Confirm' }, { type: 'QUICK_REPLY', text: 'Not confirmed' }];
  const mk = (t: Row, conn: Row = { status: 'connected', tx_optin_confirmed: true }) => fake({ projects: [{ id: P, user_id: U }], whatsapp_templates: [t], whatsapp_connections: [{ project_id: P, ...conn }], confirmation_settings: [] });
  const v = (x: Row = {}) => ({ projectId: P, enabled: true, template_id: T, params: ['{{customer_name}}', '{{order_id}}'], ask_statuses: ['processing', 'wc-on-hold'], confirm_button: 0, decline_button: 1, no_reply_hours: 24, writeback: true, ...x });
  const f = mk(tpl(two)); assert.deepEqual(await saveSettings(deps(f), U, v()), { saved: true });
  const saved = (f.admin as never as { from: (t: string) => { maybeSingle: () => Promise<{ data: Row }> } }).from('confirmation_settings'); const row = (await saved.maybeSingle()).data; assert.deepEqual(row.ask_statuses, ['processing', 'on-hold'], 'wc- prefixes are removed'); assert.equal(row.writeback, true);
  const bad = async (m: ReturnType<typeof mk>, x: Row, re: RegExp) => assert.match((await rejects(saveSettings(deps(m), U, v(x)))).message, re);
  await bad(mk(tpl(two)), { confirm_button: 1 }, /two different buttons/); await bad(mk(tpl(two)), { confirm_button: 5 }, /two different buttons/);
  await bad(mk(tpl([{ type: 'QUICK_REPLY', text: 'Yes' }, { type: 'URL', text: 'Site' }])), {}, /two quick-reply buttons/); await bad(mk(tpl([])), {}, /two quick-reply buttons/);
  await bad(mk(tpl(two, { status: 'PENDING' })), {}, /not approved/); await bad(mk(tpl(two, { supported: false })), {}, /not approved/);
  await bad(mk(tpl(two)), { params: ['{{customer_name}}', ''] }, /Fill every template variable/);
  await bad(mk(tpl(two)), { no_reply_hours: 0 }, /between 1 and 168/); await bad(mk(tpl(two)), { no_reply_hours: 500 }, /between 1 and 168/);
  await bad(mk(tpl(two)), { ask_statuses: [] }, /order statuses/); await bad(mk(tpl(two)), { ask_statuses: ['bad status!'] }, /order statuses/);
  await bad(mk(tpl(two)), { declined_wc_status: 'x y' }, /status names/);
  await bad(mk(tpl(two), { status: 'disconnected', tx_optin_confirmed: true }), {}, /Connect WhatsApp/); await bad(mk(tpl(two), { status: 'connected', tx_optin_confirmed: false }), {}, /agreed to receive order updates/);
  await bad(mk(tpl(two)), { template_id: null }, /approved template/);
  const other = fake({ projects: [{ id: P, user_id: 'someone-else' }] }); assert.equal((await rejects(saveSettings(deps(other), U, v()))).message, 'Project not found', 'other owners cannot change the settings');
  // switching off needs no template
  assert.deepEqual(await saveSettings(deps(mk(tpl(two))), U, v({ enabled: false, template_id: null })), { saved: true });
  // manual answers: only the owner, only yes/no
  const mf = base(); (mf.admin as never as { from: unknown }); assert.equal((await rejects(manualAnswer(deps(mf), 'not-the-owner', { id: CF, answer: 'yes' }))).message, 'Not found');
  assert.equal((await rejects(manualAnswer(deps(base()), U, { id: CF, answer: 'maybe' }))).message, 'Choose confirm or decline.');
  assert.equal((await manualAnswer(deps(base()), U, { id: CF, answer: 'yes' })).changed, true);
  // access test: a read-only key is named, not hidden
  const tw = fake({ projects: [{ id: P, user_id: U }], orders: [{ project_id: P, source: 'woocommerce', external_id: '1001', integration_id: 'i1' }] });
  assert.deepEqual(await testWriteAccess(deps(tw), U, { projectId: P }), { writable: true });
  assert.match((await rejects(testWriteAccess(deps(tw, woo([], new WooError('forbidden', 'These API keys cannot change orders. Read/Write needed.'))), U, { projectId: P }))).message, /cannot change orders/);
  assert.match((await rejects(testWriteAccess(deps(fake({ projects: [{ id: P, user_id: U }], orders: [] })), U, { projectId: P }))).message, /No store orders/);
}
console.log('confirmation tests passed');
