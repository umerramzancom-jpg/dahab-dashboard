// Spin and win: signed webhook, win parsing, reminder sending, owner actions.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { createSecret, handleSpinWebhook, kindOf, parseWin, runSpinCron, saveSettings, sendNow, skipWin, spinOrderPlaced, verifySpinSignature, type SpinDeps } from '../src/lib/spin/engine.ts';
import { decryptJson, encryptJson } from '../src/lib/integrations/crypto.ts';

const U = 'aaaaaaaa-0000-0000-0000-00000000000a', P = '11111111-0000-0000-0000-00000000000a', W = 'e1000000-0000-0000-0000-000000000001', T = 'd1000000-0000-0000-0000-000000000001', G = 'd1000000-0000-0000-0000-000000000002', CU = 'c1000000-0000-0000-0000-000000000001';
const rejects = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as Error; } assert.fail('expected rejection'); };
const keys = { current: randomBytes(32) }, secret = 'spin_test_secret';
const NOW = Date.UTC(2026, 11, 4, 10, 0, 0), ts = String(Math.floor(NOW / 1000));
const sign = (raw: string, t = ts, s = secret) => `sha256=${createHmac('sha256', s).update(`${t}.${raw}`).digest('hex')}`;

// ---- signature
{
  const raw = '{"event":"ping"}';
  assert.equal(verifySpinSignature(raw, ts, sign(raw), secret, NOW), true);
  assert.equal(verifySpinSignature(raw, ts, sign(raw), 'other', NOW), false, 'wrong secret');
  assert.equal(verifySpinSignature(raw + ' ', ts, sign(raw), secret, NOW), false, 'a changed body');
  assert.equal(verifySpinSignature(raw, ts, sign(raw, String(Number(ts) + 1)), secret, NOW), false, 'a changed timestamp');
  assert.equal(verifySpinSignature(raw, ts, sign(raw), secret, NOW + 11 * 60_000), false, 'a replayed old message');
  assert.equal(verifySpinSignature(raw, ts, sign(raw), secret, NOW - 11 * 60_000), false, 'a message from the future');
  for (const bad of [null, '', 'sha256=zz', 'abc', sign(raw).replace('sha256=', 'sha1=')]) assert.equal(verifySpinSignature(raw, ts, bad, secret, NOW), false, String(bad));
  assert.equal(verifySpinSignature(raw, null, sign(raw), secret, NOW), false); assert.equal(verifySpinSignature(raw, 'abc', sign(raw), secret, NOW), false);
}

// ---- parsing
{
  const ok = { event: 'prize_won', spin_id: '42', phone: '0300 1234567', prize: { name: '10% OFF', type: 'percent', value: 10, gift: false }, coupon_code: 'DAHAB-ABC', expires_at: '2026-12-10T10:00:00+00:00', shop_url: 'https://shop.test/shop', won_at: '2026-12-04T09:59:00+00:00' };
  const w = parseWin(ok)!;
  assert.equal(w.phone, '+923001234567', 'a local number becomes international'); assert.equal(w.kind, 'discount'); assert.equal(w.prize_value, 10); assert.equal(w.coupon_code, 'DAHAB-ABC'); assert.equal(w.expires_at, '2026-12-10T10:00:00.000Z');
  assert.equal(parseWin({ ...ok, prize: { name: 'Buy 2 get 1 free', type: 'bogo', gift: true } })!.kind, 'gift');
  assert.equal(parseWin({ ...ok, prize: { name: 'Free shipping', type: 'free_shipping' } })!.kind, 'shipping');
  assert.equal(kindOf('fixed_cart', false), 'discount');
  assert.equal(parseWin({ ...ok, shop_url: 'http://insecure.test' })!.shop_url, null, 'only https links');
  assert.equal(parseWin({ ...ok, expires_at: 'soon' })!.expires_at, null);
  for (const bad of [null, 'x', {}, { ...ok, event: 'other' }, { ...ok, spin_id: '' }, { ...ok, phone: '123' }, { ...ok, prize: {} }]) assert.equal(parseWin(bad), null);
}

// ---- fake database
type Row = Record<string, unknown>;
function fake(tables: Record<string, Row[]>, rpcs: Record<string, (a: Record<string, unknown>) => unknown> = {}) {
  const log: { name: string; args: Record<string, unknown> }[] = [], upserts: { table: string; row: Row }[] = [];
  const from = (t: string) => { const f: [string, unknown][] = []; let lte: [string, string] | null = null; const q: Record<string, unknown> = {};
    const rows = () => (tables[t] ?? []).filter((r) => f.every(([k, v]) => r[k] === v) && (!lte || String(r[lte[0]]) <= lte[1]));
    Object.assign(q, { select: () => q, eq: (k: string, v: unknown) => { f.push([k, v]); return q; }, lte: (k: string, v: string) => { lte = [k, v]; return q; }, order: () => q, limit: () => q,
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }), then: (res: (v: unknown) => unknown) => res({ data: rows(), error: null }),
      update: (v: Row) => ({ eq: () => ({ eq: async () => { Object.assign(rows()[0] ?? {}, v); return { error: null }; } }), }),
      upsert: async (v: Row) => { upserts.push({ table: t, row: v }); const a = (tables[t] ??= []); const i = a.findIndex((r) => r.project_id === v.project_id); if (i >= 0) a[i] = { ...a[i], ...v }; else a.push(v); return { error: null }; } });
    return q; };
  const rpc = async (name: string, args: Record<string, unknown>) => { log.push({ name, args }); const r = rpcs[name]; return { data: r ? r(args) : null, error: null }; };
  return { admin: { from, rpc } as never, log, upserts, tables };
}
const wa = (admin: unknown) => ({ admin, keys: null, baseUrl: 'https://x', audience: async () => [] }) as never;
const dep = (f: ReturnType<typeof fake>): SpinDeps => ({ admin: f.admin, wa: wa(f.admin), keys, now: () => new Date(NOW) });
const body = (o: unknown) => JSON.stringify(o);
const hook = (f: ReturnType<typeof fake>, raw: string, o: { ts?: string; sig?: string | null } = {}) => handleSpinWebhook(dep(f), P, raw, { timestamp: o.ts ?? ts, signature: o.sig === undefined ? sign(raw) : o.sig });
const base = (extra: Record<string, unknown> = {}) => fake({ spin_settings: [{ project_id: P, enabled: true, secret_enc: encryptJson({ secret }, keys.current, `spin:${P}`) }] }, { rate_limit_hit: () => true, spin_record: () => ({ recorded: true, status: 'waiting' }), ...extra });

// ---- webhook
{
  const win = { event: 'prize_won', spin_id: '7', phone: '03001234567', prize: { name: '15% OFF', type: 'percent', value: 15 }, coupon_code: 'DAHAB-XYZ', expires_at: null, won_at: null };
  const f = base(), raw = body(win); const r = await hook(f, raw);
  assert.deepEqual([r.status, r.body.ok, r.body.recorded], [200, true, true]);
  const a = f.log.find((x) => x.name === 'spin_record')!.args; assert.equal(a.p_phone, '+923001234567'); assert.equal(a.p_external, '7'); assert.equal(a.p_coupon, 'DAHAB-XYZ'); assert.equal(a.p_kind, 'discount');
  assert.equal((await hook(base(), raw, { sig: 'sha256=' + '0'.repeat(64) })).status, 401, 'bad signature');
  assert.equal((await hook(base(), raw, { sig: null })).status, 401, 'no signature');
  assert.equal((await hook(base(), raw, { ts: String(Number(ts) - 3600) })).status, 401, 'old timestamp');
  const g = base(); await hook(g, raw, { sig: 'x' }); assert.equal(g.log.some((x) => x.name === 'spin_record'), false, 'nothing is recorded without a valid signature');
  const ping = body({ event: 'ping' }); const p = await hook(base(), ping); assert.deepEqual([p.status, p.body.ping], [200, true], 'the plugin test message');
  assert.equal((await hook(base(), body({ ...win, phone: 'abc' }))).status, 422, 'a usable win is required');
  assert.equal((await hook(base(), '{not json', { sig: 'x' })).status, 401, 'unsigned garbage is refused before it is read');
  const bj = '{not json'; assert.equal((await hook(base(), bj)).status, 400, 'signed garbage is a bad request');
  assert.equal((await handleSpinWebhook(dep(fake({ spin_settings: [] })), P, raw, { timestamp: ts, signature: sign(raw) })).status, 404, 'no secret yet');
  assert.equal((await handleSpinWebhook(dep(base()), 'not-a-uuid', raw, { timestamp: ts, signature: sign(raw) })).status, 404);
  assert.equal((await hook(base({ rate_limit_hit: () => false }), raw)).status, 429, 'rate limit');
  const wrongKey = fake({ spin_settings: [{ project_id: P, enabled: true, secret_enc: encryptJson({ secret }, randomBytes(32), `spin:${P}`) }] }, { rate_limit_hit: () => true });
  assert.equal((await hook(wrongKey, raw)).status, 500, 'an unreadable secret is a server problem, not a 401');
  const dup = await hook(base({ spin_record: () => ({ recorded: false, reason: 'duplicate' }) }), raw); assert.deepEqual([dup.status, dup.body.recorded, dup.body.reason], [200, true === false, 'duplicate'], 'a repeat delivery is acknowledged');
  const failing = base(); (failing.admin as { rpc: unknown }).rpc = async (n: string) => (n === 'spin_record' ? { data: null, error: { message: 'boom' } } : { data: true, error: null }); assert.equal((await hook(failing, raw)).status, 500, 'a database failure makes the plugin retry');
}

// ---- order placed never throws
{ const f = fake({}); await spinOrderPlaced(f.admin, P, '1001'); assert.equal(f.log[0].args.p_order_external_id, '1001'); const boom = { rpc: async () => { throw new Error('x'); } } as never; await spinOrderPlaced(boom, P, '1'); }

// ---- sending reminders
{
  const prepared = (extra: Record<string, unknown> = {}) => ({ action: 'send', project_id: P, customer_id: CU, template_id: T, params: ['{{customer_name}}', '{{prize}}', '{{coupon_code}}', '{{expires}}'], customer_name: 'Ayesha', prize_name: '10% OFF', kind: 'discount', coupon_code: 'DAHAB-ABC', expires_at: '2026-12-10T10:00:00Z', shop_url: 'https://shop.test/', ...extra });
  const mk = (prep: unknown, queue: unknown) => fake({ spin_wins: [{ id: W, project_id: P, status: 'waiting', remind_at: '2026-12-04T09:00:00.000Z' }], projects: [{ id: P, name: 'Dahab', timezone: 'Asia/Karachi' }] }, { spin_prepare: () => prep, wa_queue_automation: () => queue, spin_mark: () => true, rate_limit_hit: () => true });
  const f = mk(prepared(), { queued: true, skip_reason: null, duplicate: false });
  const r = await runSpinCron(dep(f), Date.now() + 5000);
  assert.deepEqual(r, { sent: 1, closed: 0, failed: 0 });
  const q = f.log.find((x) => x.name === 'wa_queue_automation')!.args;
  assert.equal(q.p_kind, 'promotional', 'a reminder is a promotion, so consent is enforced'); assert.equal(q.p_key, `spin:${W}`, 'one reminder per win, whatever happens'); assert.equal(q.p_template, T);
  const v = q.p_vars as Record<string, unknown>; assert.equal(v.coupon_code, 'DAHAB-ABC'); assert.equal(v.prize, '10% OFF'); assert.equal(v.customer_name, 'Ayesha'); assert.equal(v.expires, '10 Dec 2026'); assert.deepEqual(v._params, ['{{customer_name}}', '{{prize}}', '{{coupon_code}}', '{{expires}}']);
  assert.equal(f.log.find((x) => x.name === 'spin_mark')!.args.p_status, 'sent');
  // a duplicate queue (the message already exists) counts as sent and is never sent twice
  const d = mk(prepared(), { queued: false, skip_reason: null, duplicate: true }); assert.equal((await runSpinCron(dep(d), Date.now() + 5000)).sent, 1);
  // not allowed to send: closed with a readable reason
  const s = mk(prepared(), { queued: false, skip_reason: 'consent_withdrawn', duplicate: false }); assert.deepEqual(await runSpinCron(dep(s), Date.now() + 5000), { sent: 0, closed: 1, failed: 0 });
  const mark = s.log.find((x) => x.name === 'spin_mark')!.args; assert.equal(mark.p_status, 'skipped'); assert.match(String(mark.p_detail), /opted out/);
  // already ordered or expired: nothing is sent
  for (const action of ['converted', 'expired']) { const c = mk({ action }, null); assert.deepEqual(await runSpinCron(dep(c), Date.now() + 5000), { sent: 0, closed: 1, failed: 0 }); assert.equal(c.log.some((x) => x.name === 'wa_queue_automation'), false, action); }
  assert.deepEqual(await runSpinCron(dep(mk({ action: 'failed' }, null)), Date.now() + 5000), { sent: 0, closed: 0, failed: 1 });
  assert.deepEqual(await runSpinCron(dep(mk({ action: 'wait' }, null)), Date.now() + 5000), { sent: 0, closed: 0, failed: 0 });
  // not due yet: not even looked at
  const early = fake({ spin_wins: [{ id: W, project_id: P, status: 'waiting', remind_at: '2026-12-04T11:00:00.000Z' }] }, { spin_prepare: () => prepared() }); await runSpinCron(dep(early), Date.now() + 5000); assert.equal(early.log.length, 0, 'future reminders are left alone');
  // a missing name falls back to a friendly word
  const n = mk(prepared({ customer_name: null }), { queued: true, skip_reason: null, duplicate: false }); await runSpinCron(dep(n), Date.now() + 5000); assert.equal((n.log.find((x) => x.name === 'wa_queue_automation')!.args.p_vars as Record<string, unknown>).customer_name, 'there');
  // owner actions
  const own = fake({ spin_wins: [{ id: W, project_id: P, user_id: U, status: 'waiting', remind_at: '2026-12-05T00:00:00.000Z', detail: null }], projects: [{ id: P, name: 'Dahab', timezone: 'UTC' }] }, { spin_prepare: () => prepared(), wa_queue_automation: () => ({ queued: true, skip_reason: null, duplicate: false }), spin_mark: () => true });
  assert.equal((await sendNow(dep(own), U, { id: W })).result, 'sent');
  assert.equal((await rejects(sendNow(dep(own), 'someone-else', { id: W }))).message, 'Not found', 'only the owner');
  assert.equal((await skipWin(dep(own), U, { id: W })).skipped, true); assert.equal(own.log.filter((x) => x.name === 'spin_mark').pop()!.args.p_detail, 'Skipped by you.');
  assert.equal((await rejects(skipWin(dep(own), U, { id: 'nope' }))).message, 'Not found');
}

// ---- secret and settings
{
  const f = fake({ projects: [{ id: P, user_id: U }] });
  const { secret: s1 } = await createSecret(dep(f), U, { projectId: P });
  assert.match(s1, /^spin_[A-Za-z0-9_-]{30,}$/);
  const stored = f.upserts[0].row; assert.equal(stored.secret_set, true); assert.equal(JSON.stringify(stored).includes(s1), false, 'the secret is never stored in the clear');
  assert.equal(decryptJson<{ secret: string }>(stored.secret_enc as string, keys, `spin:${P}`).value.secret, s1, 'but can be read back by the server');
  const { secret: s2 } = await createSecret(dep(f), U, { projectId: P }); assert.notEqual(s1, s2);
  assert.equal((await rejects(createSecret(dep(f), 'other', { projectId: P }))).message, 'Project not found');
  const tpl = (id: string, count: number, x: Row = {}) => ({ id, project_id: P, status: 'APPROVED', supported: true, param_count: count, ...x });
  const mk = (t: Row[] = [tpl(T, 3), tpl(G, 2)], secretSet = true, conn = 'connected') => fake({ projects: [{ id: P, user_id: U }], whatsapp_templates: t, spin_settings: [{ project_id: P, secret_set: secretSet }], whatsapp_connections: [{ project_id: P, status: conn }] });
  const v = (x: Row = {}) => ({ projectId: P, enabled: true, delay_minutes: 120, max_age_hours: 72, template_id: T, params: ['{{customer_name}}', '{{prize}}', '{{coupon_code}}'], gift_template_id: G, gift_params: ['{{customer_name}}', '{{prize}}'], consent_attested: true, ...x });
  const g = mk(); assert.deepEqual(await saveSettings(dep(g), U, v()), { saved: true });
  const row = g.upserts.at(-1)!.row; assert.equal(row.delay_minutes, 120); assert.equal(row.consent_attested, true); assert.equal('secret_enc' in row, false, 'saving settings never touches the secret');
  const bad = async (m: ReturnType<typeof mk>, x: Row, re: RegExp) => assert.match((await rejects(saveSettings(dep(m), U, v(x)))).message, re);
  await bad(mk(), { delay_minutes: 1 }, /5 minutes and 2 days/); await bad(mk(), { delay_minutes: 99999 }, /5 minutes and 2 days/); await bad(mk(), { delay_minutes: 2.5 }, /5 minutes and 2 days/);
  await bad(mk(), { max_age_hours: 0 }, /1 and 720/);
  await bad(mk(), { template_id: null }, /Choose the reminder template/);
  await bad(mk([tpl(T, 3, { status: 'PENDING' }), tpl(G, 2)]), {}, /not approved/); await bad(mk([tpl(T, 3, { supported: false }), tpl(G, 2)]), {}, /not approved/);
  await bad(mk([]), {}, /not found/);
  await bad(mk(), { params: ['{{customer_name}}', '', '{{coupon_code}}'] }, /Fill every variable/);
  await bad(mk(), { gift_params: ['{{customer_name}}', ''] }, /gift reminder/);
  await bad(mk(undefined, false), {}, /Create the secret first/); await bad(mk(undefined, true, 'needs_setup'), {}, /Connect WhatsApp/);
  assert.deepEqual(await saveSettings(dep(mk(undefined, false)), U, v({ enabled: false, template_id: null, gift_template_id: null })), { saved: true }); // switching off needs nothing
  assert.equal((await rejects(saveSettings(dep(mk()), 'other', v()))).message, 'Project not found');
  const short = mk([tpl(T, 4), tpl(G, 2)]); await saveSettings(dep(short), U, v({ params: ['a'] }).enabled ? v({ enabled: false, params: ['a'] }) : v()); assert.equal((short.upserts.at(-1)!.row.params as string[]).length, 4, 'the variable list follows the template');
}
console.log('spin tests passed');
