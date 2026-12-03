// Tracking: request validation, webhook signature and events, the browser script itself (run against a fake page), the journey helpers, and the public ingest rules.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { allowedHostsFor, cleanBrowserEvents, cleanUrl, hashOrderKey, parseBody, hostAllowed } from '../src/lib/tracking/validate.ts';
import { orderEvents, signatureFor, verifySignature } from '../src/lib/tracking/webhook.ts';
import { TRACKER_SOURCE } from '../src/lib/tracking/script.ts';
import { ingestBrowser, processWebhook } from '../src/lib/tracking/service.ts';
import { encryptJson } from '../src/lib/integrations/crypto.ts';
import { randomBytes } from 'node:crypto';
import { abandonedIds, describeEvent, summarizeJourney, trafficSource, type JourneyEvent } from '../src/lib/crm/journey.ts';

const KEY = 'pk_' + 'a'.repeat(32), HOSTS = allowedHostsFor('Shop.Example'), NOW = Date.parse('2026-12-03T10:00:00Z');

// ---- urls and hosts
assert.equal(cleanUrl('https://shop.example/checkout/order-received/5/?key=wc_order_SECRET#x'), 'https://shop.example/checkout/order-received/5/', 'query string and fragment are removed');
assert.equal(cleanUrl('javascript:alert(1)'), null); assert.equal(cleanUrl('nonsense'), null);
assert.deepEqual(allowedHostsFor('www.Shop.example'), ['shop.example', 'www.shop.example']);
assert.ok(hostAllowed('https://www.shop.example/a', HOSTS) && !hostAllowed('https://evil.example/a', HOSTS) && !hostAllowed('https://shop.example.evil.com/', HOSTS) && !hostAllowed(null, HOSTS));

// ---- body parsing
assert.ok('error' in parseBody('not json') && 'error' in parseBody('{}') && 'error' in parseBody(JSON.stringify({ key: 'bad', events: [] })));
assert.deepEqual('error' in parseBody('x'.repeat(40000)) ? (parseBody('x'.repeat(40000)) as { error: string }).error : '', 'too_large');
assert.equal(((parseBody(JSON.stringify({ key: KEY, events: Array.from({ length: 50 }, (_, i) => ({ i })) })) as { events: unknown[] }).events).length, 20, 'at most 20 events per request');

// ---- event cleaning
const ev = (o: Record<string, unknown>) => ({ event_id: 'evt-' + Math.random().toString(36).slice(2, 12), type: 'page_view', visitor_id: 'visitor-abc12345', session_id: 'session-abc1', url: 'https://shop.example/rings/?utm_source=x', ts: new Date(NOW).toISOString(), ...o });
const { clean, dropped } = cleanBrowserEvents([
  ev({}), ev({ type: 'product_view', product_id: '9', product_name: 'Gold  Ring\u0000', price: '2500', qty: 'abc' }),
  ev({ type: 'order_completed' }),                                   // money events are not accepted from a browser
  ev({ url: 'https://evil.example/' }),                              // another website
  ev({ visitor_id: 'x' }), ev({ event_id: 'short' }), null, 'junk',
  ev({ type: 'order_placed', order_id: '123', order_key: 'wc_order_ABCDEF123456' }), ev({ type: 'order_placed', order_id: 'abc' }),
  ev({ type: 'add_to_cart', qty: 0, price: -5, cart_value: 1e12 }), ev({ ts: '1999-01-01T00:00:00Z' }),
], HOSTS, NOW);
assert.equal(clean.length, 5, 'valid events kept: ' + clean.map((c) => c.type)); assert.equal(dropped, 7);
assert.equal(clean[0].url, 'https://shop.example/rings/', 'no query string stored'); assert.equal(clean[1].product_name, 'Gold  Ring', 'control characters removed'); assert.equal(clean[1].qty, undefined);
const placed = clean.find((c) => c.type === 'order_placed')!;
assert.equal(placed.key_hash, hashOrderKey('wc_order_ABCDEF123456')); assert.ok(!JSON.stringify(placed).includes('ABCDEF123456'), 'the raw order key is never kept');
const cart = clean.find((c) => c.type === 'add_to_cart')!; assert.equal(cart.qty, '1', 'a quantity below 1 becomes 1'); assert.equal(cart.price, undefined, 'negative price dropped'); assert.equal(cart.cart_value, undefined, 'absurd cart value dropped');
assert.equal(clean[4].ts, null, 'a timestamp far from now is replaced by the server time');

// ---- webhook signature and events
const body = JSON.stringify({ id: 77, status: 'completed', order_key: 'wc_order_KEYKEYKEY1', date_created_gmt: '2026-11-30T08:00:00', date_modified_gmt: '2026-12-01T09:00:00', total: '4500', refunds: [{ id: 9, total: '-500' }] });
const sig = signatureFor(body, 'whsec_test');
assert.ok(verifySignature(body, sig, 'whsec_test')); assert.ok(!verifySignature(body + ' ', sig, 'whsec_test'), 'changed body'); assert.ok(!verifySignature(body, sig, 'other')); assert.ok(!verifySignature(body, null, 'whsec_test')); assert.ok(!verifySignature(body, '', 'whsec_test'));
const oe = orderEvents(JSON.parse(body));
assert.deepEqual(oe.map((e) => e.event_id), ['wh:77:placed', 'wh:77:completed', 'wh:77:refund:9'], 'stable ids make repeated deliveries harmless');
assert.equal(oe[0].ts, '2026-11-30T08:00:00.000Z'); assert.equal(oe[2].cart_value, '500'); assert.equal(oe[0].key_hash, hashOrderKey('wc_order_KEYKEYKEY1'));
assert.deepEqual(orderEvents({ id: 5, status: 'cancelled', date_created_gmt: '2026-11-01T00:00:00' }).map((e) => e.type), ['order_placed', 'order_cancelled']);
assert.deepEqual(orderEvents({ id: 5, status: 'trash' }), []); assert.deepEqual(orderEvents({ id: 'x' }), []);

// ---- public ingest rules (fake database)
function fakeAdmin(site: unknown, limitOk = true) {
  const calls: [string, unknown][] = [];
  return { calls, admin: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: site }) }) }) }), rpc: async (n: string, a: unknown) => { calls.push([n, a]); return { data: n === 'rate_limit_hit' ? limitOk : null, error: null }; } } as never };
}
const good = JSON.stringify({ key: KEY, events: [ev({}), ev({ type: 'order_placed', order_id: '55', order_key: 'wc_order_ZZZZZZ1234' })] });
const site = { id: 'site-1', enabled: true, allowed_hosts: HOSTS };
let f = fakeAdmin(site);
let r = await ingestBrowser(f.admin, good, 'https://shop.example', '1.2.3.4', NOW);
assert.equal(r.status, 202); assert.equal(r.allowOrigin, 'https://shop.example');
assert.deepEqual(f.calls.filter(([n]) => n === 'track_ingest').length, 1); assert.ok(f.calls.some(([n, a]) => n === 'track_link_order' && (a as { p_order_external_id: string }).p_order_external_id === '55'), 'order claims are checked for a link');
f = fakeAdmin(site); r = await ingestBrowser(f.admin, good, 'https://evil.example', '1.2.3.4', NOW); assert.equal(r.status, 403); assert.equal(r.allowOrigin, undefined, 'no CORS grant for other websites'); assert.equal(f.calls.length, 0, 'nothing written');
f = fakeAdmin(site); r = await ingestBrowser(f.admin, good, null, '1.2.3.4', NOW); assert.equal(r.status, 403, 'no Origin header: refused');
f = fakeAdmin(null); r = await ingestBrowser(f.admin, good, 'https://shop.example', '1.2.3.4', NOW); assert.equal(r.status, 404, 'unknown key');
f = fakeAdmin({ ...site, enabled: false }); r = await ingestBrowser(f.admin, good, 'https://shop.example', '1.2.3.4', NOW); assert.equal(r.status, 404, 'disabled site looks the same as an unknown one');
f = fakeAdmin(site, false); r = await ingestBrowser(f.admin, good, 'https://shop.example', '1.2.3.4', NOW); assert.equal(r.status, 429); assert.ok(!f.calls.some(([n]) => n === 'track_ingest'), 'rate limited: nothing stored');
f = fakeAdmin(site); r = await ingestBrowser(f.admin, 'garbage', 'https://shop.example', '1.2.3.4', NOW); assert.equal(r.status, 400);

// ---- the browser script, run against a fake page
function page(opts: { attrs?: Record<string, string>; path?: string; search?: string; bodyClass?: string; dnt?: boolean; cookie?: string } = {}) {
  const sent: { events: Record<string, unknown>[] }[] = [], listeners: Record<string, (() => void)[]> = {}, store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k) }; };
  let cookie = opts.cookie ?? '', timers: (() => void)[] = [];
  const attrs: Record<string, string> = { 'data-key': KEY, ...(opts.attrs ?? {}) };
  const loc = { origin: 'https://shop.example', pathname: opts.path ?? '/rings/', search: opts.search ?? '', protocol: 'https:' };
  const doc = {
    currentScript: { getAttribute: (k: string) => attrs[k] ?? null, src: 'https://app.example/andaza.js' }, readyState: 'complete', referrer: 'https://www.google.com/', body: { className: opts.bodyClass ?? '' },
    get cookie() { return cookie; }, set cookie(v: string) { const [kv, ...rest] = v.split(';'); const [k, val] = kv.split('='); const dead = rest.some((x) => /Max-Age=0/i.test(x)); cookie = cookie.split('; ').filter((c) => c && !c.startsWith(k + '=')).concat(dead ? [] : [kv]).join('; '); },
    querySelector: () => null, addEventListener: (n: string, fn: () => void) => { (listeners[n] ??= []).push(fn); }, visibilityState: 'visible',
  };
  const win: Record<string, unknown> = { localStorage: store(), sessionStorage: store(), addEventListener: (n: string, fn: () => void) => { (listeners['w:' + n] ??= []).push(fn); }, crypto: { getRandomValues: (a: Uint8Array) => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } } };
  const nav = { doNotTrack: opts.dnt ? '1' : null, sendBeacon: (_u: string, b: { __t: string }) => { sent.push(JSON.parse(b.__t)); return true; } };
  class FakeBlob { __t: string; constructor(parts: string[]) { this.__t = parts.join(''); } }
  const ctx = vm.createContext({ window: win, document: doc, navigator: nav, location: loc, URL, URLSearchParams, Blob: FakeBlob, Date, JSON, Uint8Array, Math, encodeURIComponent, decodeURIComponent, RegExp, setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, fetch: () => Promise.resolve() });
  Object.assign(win, { navigator: nav, document: doc, location: loc });
  for (const k of ['navigator', 'document', 'location']) (ctx as Record<string, unknown>)[k] = win[k];
  vm.runInContext(TRACKER_SOURCE, ctx);
  return { win, sent, run: () => { const t = timers; timers = []; t.forEach((fn) => fn()); }, fire: (n: string) => (listeners[n] ?? []).forEach((fn) => fn()), get cookie() { return cookie; }, store: win.localStorage as { getItem(k: string): string | null; setItem(k: string, v: string): void } };
}
// waits for consent
let p = page(); p.run(); assert.equal(p.sent.length, 0, 'nothing is sent before the visitor accepts'); assert.equal(p.cookie, '', 'no cookie before consent');
(p.win.Andaza as { consent(g: boolean): void }).consent(true); p.run();
assert.equal(p.sent.length, 1); assert.equal(p.sent[0].events[0].type, 'page_view'); assert.equal(p.sent[0].events[0].url, 'https://shop.example/rings/'); assert.match(p.cookie, /andaza_vid=[a-z0-9]{24}/);
// withdrawing consent stops everything and clears the cookie
(p.win.Andaza as { consent(g: boolean): void }).consent(false); assert.equal(p.cookie, '', 'cookie removed'); p.sent.length = 0;
// do not track wins over consent
p = page({ dnt: true }); (p.win.Andaza as { consent(g: boolean): void }).consent(true); p.run(); assert.equal(p.sent.length, 0, 'Do Not Track is respected');
// "not required" mode sends straight away, with campaign tags
p = page({ attrs: { 'data-consent': 'not-required' }, search: '?utm_source=facebook&utm_medium=paid&utm_campaign=eid&fbclid=abc123' }); p.run();
const e0 = p.sent[0].events[0]; assert.equal(e0.utm_source, 'facebook'); assert.equal(e0.utm_campaign, 'eid'); assert.equal(e0.fbclid, 'abc123'); assert.equal(e0.referrer, 'https://www.google.com/');
// the thank-you page reports the order id and key, not a page view
p = page({ attrs: { 'data-consent': 'not-required' }, path: '/checkout/order-received/812/', search: '?key=wc_order_ABC123XYZ9', bodyClass: 'woocommerce-order-received' }); p.run();
assert.equal(p.sent[0].events.length, 1); assert.equal(p.sent[0].events[0].type, 'order_placed'); assert.equal(p.sent[0].events[0].order_id, '812'); assert.equal(p.sent[0].events[0].order_key, 'wc_order_ABC123XYZ9'); assert.ok(!String(p.sent[0].events[0].url).includes('key='), 'the key is not in the page address');
// an invalid site key does nothing
p = page({ attrs: { 'data-key': 'nope', 'data-consent': 'not-required' } }); p.run(); assert.equal(p.sent.length, 0);
// what the script sends passes the server's own validation
const accepted = cleanBrowserEvents(page({ attrs: { 'data-consent': 'not-required' } }).sent.concat([]).flatMap((x) => x.events), HOSTS, NOW);
p = page({ attrs: { 'data-consent': 'not-required' } }); p.run(); assert.equal(cleanBrowserEvents(p.sent[0].events, HOSTS, Date.now()).clean.length, 1, 'script output is accepted by the server rules'); void accepted;

// ---- journey helpers
const J = (o: Partial<JourneyEvent>): JourneyEvent => ({ id: 'i', event_id: 'e', type: 'page_view', source: 'browser', visitor_id: 'v', session_id: 's1', occurred_at: '2026-11-20T10:00:00Z', page_url: null, landing_url: null, referrer: null, product_id: null, product_name: null, price: null, quantity: null, cart_value: null, order_external_id: null, utm_source: null, utm_medium: null, utm_campaign: null, fbclid: null, ...o });
assert.equal(trafficSource({ utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'eid', fbclid: null, referrer: null }), 'facebook / paid / eid');
assert.equal(trafficSource({ utm_source: null, utm_medium: null, utm_campaign: null, fbclid: 'x', referrer: null }), 'Meta ad click');
assert.equal(trafficSource({ utm_source: null, utm_medium: null, utm_campaign: null, fbclid: null, referrer: 'https://www.google.com/search' }), 'Link from google.com');
assert.equal(trafficSource({ utm_source: null, utm_medium: null, utm_campaign: null, fbclid: null, referrer: '' }), 'Direct visit (no referrer)');
assert.equal(describeEvent(J({ type: 'product_view', product_name: 'Gold Ring', price: '2500' }), 'PKR')?.startsWith('Viewed Gold Ring'), true); assert.equal(describeEvent(J({ type: 'page_view' }), 'PKR'), null); assert.equal(describeEvent(J({ type: 'order_placed' }), 'PKR'), null);
const sj = summarizeJourney([J({ occurred_at: '2026-11-22T10:00:00Z', session_id: 's2' }), J({ utm_source: 'facebook' }), J({ type: 'product_view', session_id: 's1' }), J({ type: 'order_placed', source: 'webhook', session_id: null })]);
assert.equal(sj.firstVisit, '2026-11-20T10:00:00Z'); assert.equal(sj.firstSource, 'facebook'); assert.equal(sj.pageViews, 2); assert.equal(sj.sessions, 2); assert.equal(sj.productViews, 1);
const order = (cid: string, date: string, status = 'delivered') => ({ customer_id: cid, order_date: date, status }) as never;
const ab = abandonedIds([
  { customer_id: 'a', type: 'checkout_abandoned', occurred_at: '2026-12-01T10:00:00Z' },    // after last order: abandoned
  { customer_id: 'b', type: 'checkout_started', occurred_at: '2026-12-01T10:00:00Z' },      // bought the same day: fine
  { customer_id: 'c', type: 'checkout_started', occurred_at: '2026-11-20T10:00:00Z' },      // bought later: fine
  { customer_id: 'd', type: 'checkout_started', occurred_at: '2026-12-01T10:00:00Z' },      // never bought (but known): abandoned
  { customer_id: 'e', type: 'page_view', occurred_at: '2026-12-01T10:00:00Z' }, { customer_id: null, type: 'checkout_started', occurred_at: '2026-12-01T10:00:00Z' },
], [order('a', '2026-10-01'), order('b', '2026-12-01'), order('c', '2026-11-25'), order('e', '2026-10-01'), order('d', '2026-12-02', 'cancelled')]);
assert.deepEqual([...ab].sort(), ['a', 'd'], 'abandoned checkouts: ' + [...ab]);
// ---- WooCommerce's unsigned connection test is answered OK; everything else must still be signed
{
  const keys = { current: randomBytes(32) }, id = 'd1000000-0000-0000-0000-000000000001', secret = 'whsec_test_secret';
  const site = { id, user_id: 'u', project_id: 'p', integration_id: 'i', enabled: true, webhook_secret_enc: encryptJson({ secret }, keys.current, `tracking:${id}`) };
  const admin = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: site }) }) }) }), rpc: async () => ({ data: true, error: null }) } as never;
  const call = (raw: string, signature: string | null) => processWebhook(admin, keys, id, raw, { signature, deliveryId: null, topic: null }, {});
  assert.deepEqual(await call('webhook_id=14', null), { status: 200, body: { ok: true, ping: true } }, 'the unsigned ping from "Save webhook" works');
  assert.equal((await call('{"id":1}', null)).status, 401, 'an unsigned order is refused');
  assert.equal((await call('{"id":1}', 'bogus')).status, 401, 'a wrongly signed order is refused');
  assert.equal((await call('webhook_id=14', 'bogus')).status, 401, 'a ping that carries a bad signature is refused');
  assert.equal((await call('webhook_id=14&x=1', null)).status, 401, 'only the exact ping shape is accepted unsigned');
  assert.deepEqual((await call('webhook_id=14', signatureFor('webhook_id=14', secret))).body, { ok: true, ping: true }, 'a signed ping works too');
}
console.log('Tracking tests passed');
