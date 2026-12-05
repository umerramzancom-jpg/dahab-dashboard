// Thank-you wording and the tracking message: placeholders, validation, the 24-hour window, and what is recorded.
import assert from 'node:assert/strict';
import { addDaysIso, DEFAULT_THANKS_NO, DEFAULT_THANKS_YES, DEFAULT_TRACKING, formatEta, renderMessage, unknownVars } from '../src/lib/confirmation/messages.ts';
import { answerConfirmation, saveSettings, sendTracking, type ConfDeps } from '../src/lib/confirmation/engine.ts';

const U = 'aaaaaaaa-0000-0000-0000-00000000000a', P = '11111111-0000-0000-0000-00000000000a', CF = 'cf000000-0000-0000-0000-000000000001', CU = 'c1000000-0000-0000-0000-000000000001', O = 'b1000000-0000-0000-0000-000000000001', T = 'd1000000-0000-0000-0000-000000000001';
const rejects = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as Error; } assert.fail('expected rejection'); };

// ---- pure helpers
assert.equal(renderMessage('Salam {name}, order {order_id}, {bogus}', { name: 'Ayesha', order_id: '714' }), 'Salam Ayesha, order 714, {bogus}', 'unknown placeholders stay visible');
assert.deepEqual(unknownVars('{name} {nope} {nope} {tracking_id}'), ['nope']);
assert.equal(formatEta('2026-12-09'), 'Wed, 9 Dec'); assert.equal(formatEta('2026-02-30'), null); assert.equal(formatEta('9 Dec'), null);
assert.equal(addDaysIso('2026-12-30', 4), '2027-01-03');
const t = renderMessage(DEFAULT_TRACKING, { name: 'Ayesha', order_id: '714', courier: 'TCS', tracking_id: 'TCS123456', delivery_date: 'Wed, 9 Dec', store: 'Dahab' });
for (const x of ['Ayesha', '714', 'TCS', 'TCS123456', 'Wed, 9 Dec', 'Dahab']) assert.ok(t.includes(x), x); assert.ok(!/[{}]/.test(t), 'every placeholder is filled');
assert.ok(!unknownVars(DEFAULT_TRACKING + DEFAULT_THANKS_YES + DEFAULT_THANKS_NO).length, 'the standard wording only uses known placeholders');

// ---- fake database with update support
type Row = Record<string, unknown>;
function fake(tables: Record<string, Row[]>, rpcs: Record<string, (a: Record<string, unknown>) => unknown> = {}) {
  const log: { name: string; args: Record<string, unknown> }[] = [];
  const from = (name: string) => { const f: [string, unknown][] = []; let upd: Row | null = null; const q: Record<string, unknown> = {};
    const rows = () => (tables[name] ?? []).filter((r) => f.every(([k, v]) => r[k] === v));
    Object.assign(q, { select: () => q, eq: (k: string, v: unknown) => { f.push([k, v]); return q; }, in: () => q, limit: () => q,
      update: (v: Row) => { upd = v; return q; },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (res: (v: unknown) => unknown) => { if (upd) for (const r of rows()) Object.assign(r, upd); return res({ data: rows(), error: null }); },
      upsert: async (v: Row) => { const a = (tables[name] ??= []); const i = a.findIndex((r) => r.project_id === v.project_id); if (i >= 0) a[i] = v; else a.push(v); return { error: null }; } });
    return q; };
  const rpc = async (name: string, args: Record<string, unknown>) => { log.push({ name, args }); const r = rpcs[name]?.(args); return r instanceof Error ? { data: null, error: r } : { data: r ?? null, error: null }; };
  return { admin: { from, rpc } as never, log, tables };
}
const wa = { admin: null, keys: null, baseUrl: 'https://x', audience: async () => [] } as never;
const deps = (f: ReturnType<typeof fake>, now = '2026-12-05T09:00:00Z'): ConfDeps => ({ admin: f.admin, wa: { ...wa, admin: f.admin }, woo: (async () => ({})) as never, now: () => new Date(now) });
const mkTrack = (over: { open?: boolean; msgStatus?: string; status?: string } = {}) => fake({
  order_confirmations: [{ id: CF, user_id: U, project_id: P, status: over.status ?? 'confirmed', customer_id: CU, phone: '+923001234567', order_id: O }],
  whatsapp_messages: [{ id: 'm1', status: over.msgStatus ?? 'sent', error: null }] },
  { wa_window_open: () => over.open ?? true, wa_queue_reply: () => 'm1' });
const good = { id: CF, courier: 'TCS', trackingId: 'TCS 123456', eta: '2026-12-09', text: 'Order 714 TCS ko diya gaya. Tracking ID: TCS 123456' };

// ---- tracking: happy path records what was sent and uses a key that cannot double-send
{
  const f = mkTrack(); const r = await sendTracking(deps(f), U, good); assert.deepEqual(r, { sent: true, status: 'sent' });
  const q = f.log.find((x) => x.name === 'wa_queue_reply')!.args; assert.equal(q.p_body, good.text); assert.equal(q.p_key, `track:${CF}:tcs123456`); assert.equal(q.p_customer, CU);
  const row = f.tables.order_confirmations[0]; assert.equal(row.tracking_courier, 'TCS'); assert.equal(row.tracking_number, 'TCS 123456'); assert.equal(row.tracking_eta, '2026-12-09'); assert.ok(row.tracking_sent_at);
}
// ---- tracking: refusals, each with a clear reason and nothing recorded
{
  const bad = async (f: ReturnType<typeof mkTrack>, x: Row, re: RegExp, status?: number) => { const e = await rejects(sendTracking(deps(f), U, { ...good, ...x })); assert.match(e.message, re); assert.equal(f.tables.order_confirmations[0].tracking_sent_at, undefined, 'nothing is recorded'); if (status) assert.equal((e as { status?: number }).status, status); };
  await bad(mkTrack({ open: false }), {}, /24-hour window is closed/, 409);
  await bad(mkTrack({ status: 'pending' }), {}, /only for orders the customer confirmed/, 409);
  await bad(mkTrack(), { courier: '' }, /Choose the courier/);
  await bad(mkTrack(), { trackingId: 'ab' }, /tracking ID/); await bad(mkTrack(), { trackingId: 'bad<id>' }, /tracking ID/);
  await bad(mkTrack(), { eta: 'tomorrow' }, /estimated delivery date/); await bad(mkTrack(), { eta: '2026-11-01' }, /in the past/);
  await bad(mkTrack(), { text: '' }, /Write the message/); await bad(mkTrack(), { text: 'Aap ka order bhej diya gaya' }, /must contain the tracking ID/);
  await bad(mkTrack({ msgStatus: 'failed' }), {}, /deliver|WhatsApp/);
  const other = fake({ order_confirmations: [{ id: CF, user_id: 'someone-else', project_id: P }] }); assert.equal((await rejects(sendTracking(deps(other), U, good))).message, 'Not found', 'other owners cannot send');
  const dup = fake({ order_confirmations: [{ id: CF, user_id: U, project_id: P, status: 'confirmed', customer_id: CU, phone: '+923001234567', order_id: O }] }, { wa_window_open: () => true, wa_queue_reply: () => null });
  assert.match((await rejects(sendTracking(deps(dup), U, good))).message, /already sent/, 'the same tracking ID is never sent twice');
}

// ---- thank-you wording: the owner's text is used with placeholders filled; empty means the Roman Urdu default
{
  const run = async (settings: Row, answer: 'yes' | 'no') => {
    const f = fake({ order_confirmations: [{ id: CF, user_id: U, project_id: P, customer_id: CU, order_id: O }], confirmation_settings: [{ project_id: P, thank_you: true, writeback: false, confirmed_wc_status: 'processing', declined_wc_status: 'cancelled', ...settings }], orders: [{ id: O, order_ref: '#714' }], customers: [{ id: CU, name: 'Ayesha Khan' }], projects: [{ id: P, name: 'Dahab' }] },
      { confirmation_answer: () => ({ changed: true, status: answer === 'yes' ? 'confirmed' : 'declined', writeback: false, note: null }), wa_queue_reply: () => 'm1' });
    await answerConfirmation(deps(f), { id: CF, answer, source: 'whatsapp', phone: '+92' }); return String(f.log.find((x) => x.name === 'wa_queue_reply')?.args.p_body);
  };
  assert.equal(await run({ thanks_yes: 'Shukria {name}, order {order_id} confirm krny ky liay.' }, 'yes'), 'Shukria Ayesha, order 714 confirm krny ky liay.');
  assert.equal(await run({}, 'yes'), renderMessage(DEFAULT_THANKS_YES, { order_id: '714' }));
  assert.equal(await run({ thanks_no: '  ' }, 'no'), renderMessage(DEFAULT_THANKS_NO, { order_id: '714' }));
  assert.ok(!/[{}]/.test(await run({}, 'no')));
}

// ---- settings: wording is validated before it is saved
{
  const base = (x: Row = {}) => ({ projectId: P, enabled: false, template_id: null, ask_statuses: ['processing'], ...x });
  const mk = () => fake({ projects: [{ id: P, user_id: U }], confirmation_settings: [] });
  const f = mk(); await saveSettings(deps(f), U, base({ thanks_yes: '  Shukria {name}  ', tracking_text: 'ID {tracking_id}', tracking_days: 5 }));
  const row = f.tables.confirmation_settings[0]; assert.equal(row.thanks_yes, 'Shukria {name}'); assert.equal(row.thanks_no, null, 'empty means the default'); assert.equal(row.tracking_days, 5);
  assert.match((await rejects(saveSettings(deps(mk()), U, base({ thanks_yes: 'hi {customer}' })))).message, /does not know/);
  assert.match((await rejects(saveSettings(deps(mk()), U, base({ tracking_text: 'no id here' })))).message, /must include \{tracking_id\}/);
  assert.match((await rejects(saveSettings(deps(mk()), U, base({ thanks_no: 'x'.repeat(501) })))).message, /too long/);
  assert.match((await rejects(saveSettings(deps(mk()), U, base({ tracking_days: 0 })))).message, /between 1 and 30/);
}
console.log('confirmation messages tests passed');
