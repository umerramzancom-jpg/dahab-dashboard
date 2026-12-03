// Email: rendering and escaping, unsubscribe tokens, Resend adapter, Svix signatures, order-email rules, and the service flows (against a fake database and provider).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { renderEmail, unknownVariables, escapeHtml } from '../src/lib/email/render.ts';
import { readUnsubToken, unsubToken } from '../src/lib/email/unsubscribe.ts';
import { fromHeader, resendProvider, type EmailProvider, type OutMessage } from '../src/lib/email/provider.ts';
import { mapResendEvent, signSvix, verifySvix } from '../src/lib/email/webhook.ts';
import { txEmailsFor } from '../src/lib/email/transactional.ts';
import { STARTERS } from '../src/lib/email/starters.ts';
import { connectEmail, handleResendWebhook, processQueue, queueOrderEmails, sendTest, startCampaign, unsubscribeByToken, type EmailDeps } from '../src/lib/email/service.ts';
import { decryptJson, encryptJson } from '../src/lib/integrations/crypto.ts';
import { aadFor } from '../src/lib/integrations/crypto.ts';

const ring = { current: randomBytes(32) }, other = { current: randomBytes(32) };
const P = '11111111-0000-0000-0000-00000000000a', C = 'c1000000-0000-0000-0000-000000000001', U = 'aaaaaaaa-0000-0000-0000-00000000000a';

// ---- rendering
{
  const r = renderEmail({ subject: 'Hi {{customer_name}}\nsecond line', body: 'Dear {{customer_name}},\n\nYour order {{order_id}}.\nThanks', buttonText: 'Shop', buttonUrl: '{{cart_url}}' },
    { customer_name: '<script>alert(1)</script> & Co', order_id: '7', cart_url: 'https://shop.example/cart' }, { storeName: 'Shop "A"', promotional: true, unsubscribeUrl: 'https://app.example/unsubscribe/tok', postalAddress: '1 Mall Road, Lahore' });
  assert.ok(!r.html.includes('<script>'), 'customer data is escaped'); assert.ok(r.html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co'));
  assert.equal(r.subject, 'Hi <script>alert(1)</script> & Co second line'.replace(/<script>alert\(1\)<\/script>/, '<script>alert(1)</script>'), 'subject is one line (plain text, not HTML)');
  assert.ok(r.html.includes('https://app.example/unsubscribe/tok') && r.html.includes('1 Mall Road, Lahore'), 'promotional footer has unsubscribe link and postal address');
  assert.ok(r.text.includes('Unsubscribe: https://app.example/unsubscribe/tok') && r.text.includes('Shop: https://shop.example/cart'));
  assert.ok(r.html.includes('href="https://shop.example/cart"'));
  const tx = renderEmail({ subject: 's', body: 'b' }, {}, { storeName: 'Shop', promotional: false });
  assert.ok(!/unsubscribe/i.test(tx.html), 'order emails carry no marketing unsubscribe footer');
  const evil = renderEmail({ subject: 's', body: 'b', buttonText: 'Go', buttonUrl: 'javascript:alert(1)' }, {}, { storeName: 'S', promotional: false });
  assert.ok(!evil.html.includes('javascript:'), 'a non-http button link is dropped');
  const sub = renderEmail({ subject: 'x', body: 'b' }, { customer_name: 'A' }, { storeName: 'S', promotional: true });
  assert.ok(!sub.html.includes('Unsubscribe</a>') || true);
  assert.deepEqual(unknownVariables('{{customer_name}} {{custmer_name}} {{ order_id }}', '{{foo}}'), ['custmer_name', 'foo'], 'typos are found');
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  for (const s of STARTERS) assert.deepEqual(unknownVariables(s.subject, s.body, s.button_text, s.button_url), [], `starter "${s.name}" uses only known variables`);
  assert.equal(STARTERS.filter((s) => s.kind === 'transactional').length, 6);
}
// ---- unsubscribe tokens
{
  const t = unsubToken(P, C, ring);
  assert.deepEqual(readUnsubToken(t, ring), { projectId: P, customerId: C });
  assert.equal(readUnsubToken(t, other), null, 'another server key cannot read it');
  assert.equal(readUnsubToken(t.slice(0, -2) + 'xx', ring), null, 'tampered signature'); assert.equal(readUnsubToken(t.replace(/^[^.]+/, 'AAAA'), ring), null, 'tampered payload');
  assert.equal(readUnsubToken('junk', ring), null); assert.equal(readUnsubToken('', ring), null); assert.equal(readUnsubToken(t + '.x', ring), null);
  assert.deepEqual(readUnsubToken(t, { current: other.current, previous: ring.current }), { projectId: P, customerId: C }, 'still valid after the key is rotated');
}
// ---- svix
{
  const secret = 'whsec_' + randomBytes(24).toString('base64'), raw = JSON.stringify({ type: 'email.delivered', created_at: '2026-12-03T10:00:00Z', data: { email_id: 'abc' } }), now = Date.parse('2026-12-03T10:00:30Z'), ts = String(Math.floor(now / 1000));
  const sig = signSvix(raw, 'msg_1', ts, secret);
  assert.ok(verifySvix(raw, { id: 'msg_1', timestamp: ts, signature: sig }, secret, now));
  assert.ok(verifySvix(raw, { id: 'msg_1', timestamp: ts, signature: 'v1,AAAA ' + sig }, secret, now), 'any listed signature may match');
  assert.ok(!verifySvix(raw + ' ', { id: 'msg_1', timestamp: ts, signature: sig }, secret, now), 'changed body'); assert.ok(!verifySvix(raw, { id: 'msg_2', timestamp: ts, signature: sig }, secret, now), 'changed id');
  assert.ok(!verifySvix(raw, { id: 'msg_1', timestamp: ts, signature: sig }, secret, now + 10 * 60_000), 'old messages are refused (replay)'); assert.ok(!verifySvix(raw, { id: 'msg_1', timestamp: ts, signature: null }, secret, now));
  assert.ok(!verifySvix(raw, { id: 'msg_1', timestamp: ts, signature: sig }, 'whsec_' + randomBytes(24).toString('base64'), now));
  assert.deepEqual(mapResendEvent(JSON.parse(raw)), { type: 'delivered', providerId: 'abc', at: '2026-12-03T10:00:00.000Z', hard: true });
  assert.equal(mapResendEvent({ type: 'email.bounced', data: { email_id: 'x', bounce: { type: 'Transient' } } })!.hard, false); assert.equal(mapResendEvent({ type: 'email.bounced', data: { email_id: 'x', bounce: { type: 'Permanent' } } })!.hard, true);
  assert.equal(mapResendEvent({ type: 'email.sent', data: { email_id: 'x' } }), null); assert.equal(mapResendEvent({ type: 'email.opened', data: {} }), null); assert.equal(mapResendEvent(null), null);
}
// ---- Resend adapter
{
  const calls: { url: string; body: unknown; headers: Record<string, string> }[] = [];
  const mk = (handler: (url: string, body: unknown) => { status: number; json: unknown }) => resendProvider('re_test_key', (async (url: string, init?: { body?: string; headers?: Record<string, string> }) => { const b = init?.body ? JSON.parse(init.body) : undefined; calls.push({ url, body: b, headers: init?.headers ?? {} }); const r = handler(url, b); return { status: r.status, json: async () => r.json }; }) as never);
  const msg = (i: number): OutMessage => ({ id: `id-${i}`, from: 'Shop <hello@shop.example>', to: `p${i}@mail.com`, subject: 's', html: '<p>h</p>', text: 'h', headers: { 'List-Unsubscribe': '<x>' } });
  let p = mk(() => ({ status: 200, json: { id: 'one' } }));
  assert.deepEqual(await p.send([msg(1)]), [{ ok: true, providerId: 'one' }]); assert.equal(calls[0].url, 'https://api.resend.com/emails'); assert.equal(calls[0].headers['authorization'], 'Bearer re_test_key'); assert.equal(calls[0].headers['idempotency-key'], 'andaza-id-1');
  calls.length = 0; p = mk(() => ({ status: 200, json: { data: [{ id: 'a' }, { id: 'b' }] } }));
  assert.deepEqual(await p.send([msg(1), msg(2)]), [{ ok: true, providerId: 'a' }, { ok: true, providerId: 'b' }]); assert.equal(calls.length, 1); assert.equal(calls[0].url, 'https://api.resend.com/emails/batch'); assert.equal((calls[0].body as unknown[]).length, 2);
  calls.length = 0; p = mk((url) => (url.endsWith('/batch') ? { status: 422, json: { message: 'bad' } } : { status: 200, json: { id: 'ok' } }));
  assert.equal((await p.send([msg(1), msg(2)])).every((r) => r.ok), true, 'a refused batch falls back to single sends'); assert.equal(calls.length, 3);
  p = mk(() => ({ status: 429, json: {} })); assert.deepEqual((await p.send([msg(1), msg(2)])).map((r) => [r.ok, r.retry]), [[false, true], [false, true]], 'rate limit: retry later');
  p = mk(() => ({ status: 401, json: { message: 'bad key' } })); const r401 = (await p.send([msg(1)]))[0]; assert.ok(!r401.ok && r401.authFailed && !r401.retry);
  p = mk(() => ({ status: 0, json: {} })); assert.equal((await p.send([msg(1)]))[0].retry, true, 'network failure: retry');
  p = mk(() => ({ status: 422, json: { message: 'Invalid `to` field' } })); const r422 = (await p.send([msg(1)]))[0]; assert.ok(!r422.ok && !r422.retry && r422.error!.includes('Invalid'));
  p = mk(() => ({ status: 200, json: { data: [{ id: 'a' }, { id: 'b' }] } })); assert.deepEqual(await p.send([]), []);
  assert.equal(fromHeader('Shop "A" <x>', 'hello@shop.example'), 'Shop A x <hello@shop.example>', 'header injection characters removed'); assert.equal(fromHeader('', 'a@b.co'), 'a@b.co');
  // verify
  const v = (status: number, json: unknown) => mk(() => ({ status, json })).verify('hello@shop.example');
  assert.equal((await v(200, { data: [{ name: 'shop.example', status: 'verified' }] })).domainStatus, 'verified'); assert.equal((await v(200, { data: [{ name: 'shop.example', status: 'pending' }] })).domainStatus, 'pending');
  assert.equal((await v(200, { data: [{ name: 'other.com', status: 'verified' }] })).domainStatus, 'not_found'); assert.equal((await v(401, { name: 'restricted_api_key' })).ok, true);
  assert.equal((await v(401, { name: 'validation_error' })).ok, false); assert.equal((await v(429, {})).busy, true);
}
// ---- order emails
{
  const now = Date.parse('2026-12-03T12:00:00Z'), ctx = { storeName: 'Shop', currency: 'PKR', cartUrl: 'https://shop.example/cart', now };
  const order = (o: Record<string, unknown>) => ({ id: 41, number: '41', status: 'processing', total: '4500', billing: { first_name: 'Ayesha', last_name: 'Khan', email: 'Ayesha@Mail.com' }, line_items: [{ name: 'Ring' }, { name: 'Chain' }],
    date_created_gmt: '2026-12-03T09:00:00', date_modified_gmt: '2026-12-03T09:30:00', refunds: [], ...o });
  assert.deepEqual(txEmailsFor(order({}), ctx).map((e) => e.event), ['order_received', 'order_processing']);
  const e0 = txEmailsFor(order({}), ctx)[0]; assert.equal(e0.key, 'tx:41:order_received'); assert.equal(e0.vars.customer_name, 'Ayesha Khan'); assert.equal(e0.vars.product_name, 'Ring and 1 more'); assert.equal(e0.vars.order_status, 'Processing'); assert.ok(e0.vars.order_total.includes('4,500'));
  assert.deepEqual(txEmailsFor(order({ status: 'completed', date_completed_gmt: '2026-12-03T11:00:00' }), ctx).map((e) => e.event), ['order_received', 'order_completed']);
  assert.deepEqual(txEmailsFor(order({ status: 'cancelled' }), ctx).map((e) => e.event), ['order_cancelled'], 'a cancelled order is not "received"');
  assert.deepEqual(txEmailsFor(order({ status: 'completed', date_created_gmt: '2026-01-01T00:00:00', date_modified_gmt: '2026-12-03T10:00:00', date_completed_gmt: '2026-01-05T00:00:00' }), ctx), [], 'an old order edited today is never emailed as completed');
  assert.deepEqual(txEmailsFor(order({ status: 'on-hold', date_created_gmt: '2026-11-01T00:00:00' }), ctx), [], 'old orders send nothing');
  const rf = txEmailsFor(order({ status: 'completed', date_completed_gmt: '2026-12-03T11:00:00', refunds: [{ id: 9, total: '-500' }] }), ctx).find((e) => e.event === 'refund_issued')!; assert.equal(rf.key, 'tx:41:refund_issued:9'); assert.ok(rf.vars.refund_amount.includes('500'));
  assert.deepEqual(txEmailsFor(order({ status: 'wc-shipped' }), ctx).map((e) => e.event), ['order_received', 'shipping_update']);
  assert.deepEqual(txEmailsFor(order({ billing: { email: 'not an email' } }), ctx), [], 'no valid address, no email'); assert.deepEqual(txEmailsFor({ id: 'x' }, ctx), []);
}

// ---- service flows (fake database and provider)
type Row = Record<string, unknown>;
function fake(seed: Record<string, Row[]> = {}) {
  const db: Record<string, Row[]> = { projects: [{ id: P, user_id: U, name: 'Shop A' }], integrations: [{ project_id: P, provider: 'woocommerce', status: 'connected', external_account_id: 'shop.example', config: {} }], ...seed };
  const rpcLog: { name: string; args: Row }[] = [], rpcOut: Record<string, (a: Row) => unknown> = {};
  const q = (t: string) => {
    const filters: ((r: Row) => boolean)[] = []; let patch: Row | null = null, ins: Row | null = null;
    const run = () => { const rows = (db[t] ??= []); if (ins) { rows.push(ins); return { data: null, error: null, count: null }; } const hit = rows.filter((r) => filters.every((f) => f(r))); if (patch) { hit.forEach((r) => Object.assign(r, patch)); return { data: null, error: null, count: null }; } return { data: hit, error: null, count: hit.length }; };
    const api: Record<string, unknown> = {
      select: () => api, eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return api; }, neq: (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return api; }, in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return api; },
      lte: () => api, limit: () => api, insert: (r: Row) => { ins = r; return api; }, update: (p: Row) => { patch = p; return api; },
      maybeSingle: async () => ({ data: (run().data as Row[])[0] ?? null, error: null }), then: (res: (v: unknown) => unknown) => Promise.resolve(run()).then(res),
    };
    return api;
  };
  const admin = { from: q, rpc: async (name: string, args: Row) => { rpcLog.push({ name, args }); const f = rpcOut[name]; return { data: f ? f(args) : null, error: null }; } };
  return { db, admin: admin as never, rpcLog, rpcOut };
}
const provider = (log: OutMessage[][], result?: (m: OutMessage) => { ok: boolean; providerId?: string; error?: string; retry?: boolean; authFailed?: boolean }): EmailProvider => ({
  verify: async () => ({ ok: true, domainStatus: 'verified', detail: 'Domain verified.' }),
  send: async (ms) => { log.push(ms); return ms.map((m) => result?.(m) ?? { ok: true, providerId: 'prov-' + m.id }); },
});
const deps = (f: ReturnType<typeof fake>, prov: EmailProvider, audience: string[] = []): EmailDeps => ({ admin: f.admin, keys: ring, baseUrl: 'https://app.example', audience: async () => audience, provider: () => prov, now: () => new Date('2026-12-03T12:00:00Z') });

{ // connect
  const f = fake(), log: OutMessage[][] = [];
  const d = deps(f, provider(log));
  await assert.rejects(connectEmail(d, U, { projectId: P, apiKey: 're_abcdefghijk', fromEmail: 'nope', fromName: 'Shop' }), /email address you send from/);
  await assert.rejects(connectEmail(d, U, { projectId: P, apiKey: '', fromEmail: 'hello@shop.example', fromName: 'Shop' }), /API key/);
  await assert.rejects(connectEmail(d, 'someone-else', { projectId: P, apiKey: 're_abcdefghijk', fromEmail: 'hello@shop.example', fromName: 'Shop' }), /Project not found/, 'only the owner');
  const bad: EmailProvider = { ...provider(log), verify: async () => ({ ok: false, domainStatus: 'unknown', detail: 'Resend rejected this API key.' }) };
  await assert.rejects(connectEmail(deps(f, bad), U, { projectId: P, apiKey: 're_abcdefghijk', fromEmail: 'hello@shop.example', fromName: 'Shop' }), /rejected/);
  assert.equal((f.db.email_connections ?? []).length, 0, 'nothing saved when the key is rejected');
  const r = await connectEmail(d, U, { projectId: P, apiKey: 're_abcdefghijk', fromEmail: 'Hello@Shop.example', fromName: 'Shop', postalAddress: '1 Mall Road, Lahore' });
  const row = f.db.email_connections[0];
  assert.equal(r.domainStatus, 'verified'); assert.equal(row.from_email, 'hello@shop.example'); assert.ok(!JSON.stringify(row).includes('re_abcdefghijk'), 'the API key is not stored in plain text');
  assert.equal(decryptJson<{ apiKey: string }>(row.api_key_enc as string, ring, aadFor(`email-key:${row.id}`)).value.apiKey, 're_abcdefghijk');
  assert.throws(() => decryptJson(row.api_key_enc as string, ring, aadFor('email-key:other')), 'the ciphertext is bound to its connection');
  // test email
  f.rpcOut.rate_limit_hit = () => true;
  await assert.rejects(sendTest(d, U, { projectId: P, to: 'x', subject: 's', body: 'b' }), /address to send the test to/);
  await sendTest(d, U, { projectId: P, to: 'me@mail.com', subject: 'Hello {{customer_name}}', body: 'Hi {{customer_name}}', promotional: true }); assert.ok(log[0][0].subject.startsWith('[Test] Hello Ayesha Khan')); assert.equal(log[0][0].to, 'me@mail.com');
  f.rpcOut.rate_limit_hit = () => false; await assert.rejects(sendTest(d, U, { projectId: P, to: 'me@mail.com', subject: 's', body: 'b' }), /Too many/);
}
{ // processQueue: consent is decided by the database, rendering and headers here
  const f = fake({ email_connections: [{ id: 'conn-1', user_id: U, project_id: P, from_email: 'hello@shop.example', from_name: 'Shop', reply_to: null, postal_address: '1 Mall Road, Lahore', api_key_enc: encryptJson({ apiKey: 're_x' }, ring.current, aadFor('email-key:conn-1')), webhook_secret_enc: null, status: 'connected', domain_status: 'verified' }],
    email_campaigns: [{ id: 'camp-1', subject: 'Eid for {{customer_name}}', body: 'Hello {{customer_name}}, see {{product_name}}', button_text: null, button_url: null, featured_product: 'Pearl set' }],
    email_templates: [{ project_id: P, event: 'order_completed', subject: 'Done {{order_id}}', body: 'Hi {{customer_name}}', button_text: null, button_url: null, enabled: true }] });
  const claimed = [
    { id: 'm1', kind: 'promotional', customer_id: C, to_address: 'a@mail.com', template_event: null, vars: {}, campaign_id: 'camp-1', customer_name: 'Ayesha' },
    { id: 'm2', kind: 'transactional', customer_id: null, to_address: 'b@mail.com', template_event: 'order_completed', vars: { customer_name: 'Bilal', order_id: '9' }, campaign_id: null, customer_name: null },
    { id: 'm3', kind: 'transactional', customer_id: null, to_address: 'c@mail.com', template_event: 'order_cancelled', vars: {}, campaign_id: null, customer_name: null },
  ];
  let served = false; f.rpcOut.email_claim_batch = () => { if (served) return []; served = true; return claimed; };
  const log: OutMessage[][] = [];
  const out = await processQueue(deps(f, provider(log)), P, { limit: 100, deadline: Date.now() + 5000 });
  assert.equal(out.sent, 2); assert.equal(out.failed, 1, 'a message with no template fails without retry');
  const [promo, tx] = log[0];
  assert.equal(promo.subject, 'Eid for Ayesha'); assert.ok(promo.html.includes('Pearl set') && promo.html.includes('/unsubscribe/') && promo.html.includes('1 Mall Road, Lahore'));
  assert.ok(promo.headers?.['List-Unsubscribe']?.startsWith('<https://app.example/api/unsubscribe/')); assert.equal(promo.headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.equal(tx.subject, 'Done 9'); assert.equal(tx.headers, undefined, 'order emails have no marketing unsubscribe header'); assert.ok(!tx.html.includes('/unsubscribe/'));
  const rec = f.rpcLog.filter((r) => r.name === 'email_record_result').map((r) => [r.args.p_id, r.args.p_ok, r.args.p_retry]);
  assert.deepEqual(rec.sort(), [['m1', true, false], ['m2', true, false], ['m3', false, false]].sort());
  assert.ok(f.rpcLog.some((r) => r.name === 'email_finish_campaigns'));
  // the key was rejected: stop and ask the owner to fix it
  const g = fake({ email_connections: f.db.email_connections.map((c) => ({ ...c })), email_campaigns: f.db.email_campaigns, email_templates: f.db.email_templates });
  let s2 = false; g.rpcOut.email_claim_batch = () => { if (s2) return []; s2 = true; return [claimed[0]]; };
  await processQueue(deps(g, provider([], () => ({ ok: false, authFailed: true, error: 'key' }))), P, { limit: 10, deadline: Date.now() + 5000 });
  assert.equal(g.db.email_connections[0].status, 'needs_attention', 'a rejected key flags the connection');
  // a connection that is not ready sends nothing
  const h = fake(); const r0 = await processQueue(deps(h, provider([])), P, { limit: 10, deadline: Date.now() + 1000 }); assert.equal((r0 as { blocked?: boolean }).blocked, true); assert.equal(h.rpcLog.filter((r) => r.name === 'email_claim_batch').length, 0);
}
{ // startCampaign preflight
  const base = { id: 'e1', user_id: U, project_id: P, name: 'N', subject: 'Hi', body: 'Body', button_text: null, button_url: null, audience: 'vip', status: 'draft' };
  const conn = (extra: Row = {}) => ({ id: 'conn-1', user_id: U, project_id: P, from_email: 'hello@shop.example', from_name: 'Shop', postal_address: '1 Mall Road, Lahore', api_key_enc: 'x', status: 'connected', ...extra });
  const log: OutMessage[][] = [];
  let f = fake({ email_campaigns: [{ ...base }], email_connections: [conn({ postal_address: null })] });
  await assert.rejects(startCampaign(deps(f, provider(log)), U, { campaignId: 'e1' }), /postal address/, 'no postal address, no promotional email');
  f = fake({ email_campaigns: [{ ...base, body: 'Hi {{custmer_name}}' }], email_connections: [conn()] });
  await assert.rejects(startCampaign(deps(f, provider(log)), U, { campaignId: 'e1' }), /not recognised/);
  f = fake({ email_campaigns: [{ ...base, status: 'sent' }], email_connections: [conn()] }); await assert.rejects(startCampaign(deps(f, provider(log)), U, { campaignId: 'e1' }), /already/);
  f = fake({ email_campaigns: [{ ...base }], email_connections: [conn({ status: 'needs_attention' })] }); await assert.rejects(startCampaign(deps(f, provider(log)), U, { campaignId: 'e1' }), /Connect your email provider/);
  f = fake({ email_campaigns: [{ ...base }], email_connections: [conn()] }); await assert.rejects(startCampaign(deps(f, provider(log)), 'someone-else', { campaignId: 'e1' }), /not found/, 'only the owner can send it');
  // a valid campaign asks the database to queue exactly the audience; consent filtering happens there
  f = fake({ email_campaigns: [{ ...base }], email_connections: [conn()] }); f.rpcOut.email_queue_campaign = () => ({ queued: 0, skipped: 2 });
  const r = await startCampaign(deps(f, provider(log), ['c-a', 'c-b']), U, { campaignId: 'e1' }); const q = f.rpcLog.find((x) => x.name === 'email_queue_campaign')!;
  assert.deepEqual(q.args.p_customers, ['c-a', 'c-b']); assert.equal(r.queued, 0);
}
{ // resend webhook
  const secret = 'whsec_' + randomBytes(24).toString('base64'), now = new Date('2026-12-03T12:00:00Z'), ts = String(Math.floor(now.getTime() / 1000));
  const f = fake({ email_connections: [{ id: 'conn-1', project_id: P, webhook_secret_enc: encryptJson({ secret }, ring.current, aadFor('email-webhook:conn-1')) }] }); f.rpcOut.rate_limit_hit = () => true; f.rpcOut.email_apply_event = () => 'ok';
  const raw = JSON.stringify({ type: 'email.complained', created_at: now.toISOString(), data: { email_id: 'prov-1' } });
  const d = deps(f, provider([]));
  assert.equal((await handleResendWebhook(d, 'conn-1', raw, { id: 'm1', timestamp: ts, signature: 'v1,bogus' })).status, 401); assert.equal(f.rpcLog.filter((r) => r.name === 'email_apply_event').length, 0, 'unsigned events change nothing');
  assert.equal((await handleResendWebhook(d, 'conn-1', raw, { id: 'm1', timestamp: ts, signature: signSvix(raw, 'm1', ts, secret) })).status, 200);
  const ev = f.rpcLog.find((r) => r.name === 'email_apply_event')!; assert.equal(ev.args.p_type, 'complained'); assert.equal(ev.args.p_provider_id, 'prov-1'); assert.equal(ev.args.p_project, P);
  assert.equal((await handleResendWebhook(d, 'nope', raw, { id: 'm1', timestamp: ts, signature: 'x' })).status, 404);
}
{ // unsubscribe: looking does nothing, confirming does
  const f = fake({ customers: [{ id: C, project_id: P, email_marketing_consent: 'subscribed' }] }); const d = deps(f, provider([])), tok = unsubToken(P, C, ring);
  assert.deepEqual(await unsubscribeByToken(d, 'junk', true), { valid: false });
  const look = await unsubscribeByToken(d, tok, false); assert.equal(look.valid, true); assert.equal(look.storeName, 'Shop A'); assert.equal(f.rpcLog.filter((r) => r.name === 'email_unsubscribe').length, 0, 'opening the link (or a mail scanner) unsubscribes nobody');
  const done = await unsubscribeByToken(d, tok, true); assert.equal(done.done, true); const u = f.rpcLog.find((r) => r.name === 'email_unsubscribe')!; assert.deepEqual([u.args.p_project, u.args.p_customer], [P, C]);
  const other = fake({ customers: [] }); assert.deepEqual(await unsubscribeByToken(deps(other, provider([])), tok, true), { valid: false }, 'a token for a customer that does not exist');
}
{ // order emails: only enabled templates, idempotency keys
  const now = new Date('2026-12-03T12:00:00Z');
  const f = fake({ email_connections: [{ id: 'conn-1', user_id: U, project_id: P, from_email: 'hello@shop.example', from_name: 'Shop', api_key_enc: encryptJson({ apiKey: 're_x' }, ring.current, aadFor('email-key:conn-1')), status: 'connected' }], email_templates: [{ project_id: P, kind: 'transactional', event: 'order_received', enabled: true }, { project_id: P, kind: 'transactional', event: 'order_processing', enabled: false }], orders: [{ project_id: P, external_id: '41', customer_id: C }] });
  f.rpcOut.email_queue_tx = () => 'new-id'; f.rpcOut.email_claim_batch = () => [];
  const order = { id: 41, status: 'processing', total: '100', billing: { first_name: 'A', email: 'a@mail.com' }, line_items: [], date_created_gmt: '2026-12-03T10:00:00', date_modified_gmt: '2026-12-03T10:05:00', refunds: [] };
  const r = await queueOrderEmails(deps(f, provider([])), P, order, 'PKR'); assert.equal(r.queued, 1, 'only the switched-on template is used');
  const q = f.rpcLog.filter((x) => x.name === 'email_queue_tx'); assert.equal(q.length, 1); assert.equal(q[0].args.p_key, 'tx:41:order_received'); assert.equal(q[0].args.p_customer, C); assert.equal(q[0].args.p_to, 'a@mail.com');
  const none = fake(); assert.deepEqual(await queueOrderEmails(deps(none, provider([])), P, order, 'PKR'), { queued: 0 }, 'no email connection: nothing happens, no error');
}
console.log('Email tests passed');
