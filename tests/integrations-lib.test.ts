import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { aadFor, decryptJson, encryptJson, loadKeyRing, parseKey } from '../src/lib/integrations/crypto.ts';
import { BlockedHostError, ResponseTooLargeError, UrlError, isPrivateIp, normalizeStoreUrl, safeRequest } from '../src/lib/integrations/ssrf.ts';
import { DEFAULT_WOO_CONFIG, effectiveStatusMap, resolveWooConfig, wooConfigSchema } from '../src/lib/integrations/config.ts';
import { defaultCostsFor, mapOrder, mapProduct, mapVariation } from '../src/lib/integrations/woo-map.ts';
import { WooError, createWooClient } from '../src/lib/integrations/woo-client.ts';

const rejects = async (p: Promise<unknown>, name?: string) => { try { await p; } catch (e) { if (name) assert.equal((e as Error).name, name, String((e as Error).message)); return e as Error; } assert.fail('expected a rejection'); };

// ================= crypto =================
{
  const key = randomBytes(32), other = randomBytes(32), aad = aadFor('int-1');
  const secret = { consumer_key: 'ck_abc123', consumer_secret: 'cs_VERY_SECRET' };
  const t = encryptJson(secret, key, aad);
  assert.ok(t.startsWith('v1.') && t.split('.').length === 4);
  assert.ok(!t.includes('cs_VERY_SECRET') && !Buffer.from(t.split('.')[3], 'base64url').toString().includes('cs_VERY_SECRET'), 'plaintext leaked into the ciphertext');
  assert.notEqual(t, encryptJson(secret, key, aad), 'IV must be random per call');
  assert.deepEqual(decryptJson(t, { current: key }, aad), { value: secret, usedPrevious: false });
  assert.throws(() => decryptJson(t, { current: key }, aadFor('int-2')), /could not be decrypted/);                    // bound to its integration
  assert.throws(() => decryptJson(t, { current: other }, aad), /could not be decrypted/);                              // wrong key
  const [v, iv, tag, ct] = t.split('.');
  const flip = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  for (const bad of [`${v}.${flip(iv)}.${tag}.${ct}`, `${v}.${iv}.${flip(tag)}.${ct}`, `${v}.${iv}.${tag}.${flip(ct)}`, `v2.${iv}.${tag}.${ct}`, 'garbage', '', `${v}.${iv}.${tag}`]) assert.throws(() => decryptJson(bad, { current: key }, aad), /could not be decrypted/, `tampered token accepted: ${bad.slice(0, 20)}`);
  assert.deepEqual(decryptJson(t, { current: other, previous: key }, aad), { value: secret, usedPrevious: true });  // key rotation
  const e = (() => { try { decryptJson(t, { current: other }, aad); } catch (x) { return x as Error; } })()!;
  assert.ok(!e.message.includes('cs_VERY') && !e.message.includes(key.toString('base64')), 'error message leaks');
  const b64 = key.toString('base64');
  assert.deepEqual(parseKey(b64), key);
  for (const bad of ['', undefined, 'short', Buffer.alloc(16).toString('base64'), Buffer.alloc(33).toString('base64'), '!!!not base64!!!' + 'A'.repeat(30)]) assert.throws(() => parseKey(bad as string), /32 random bytes/);
  assert.throws(() => loadKeyRing({}), /INTEGRATION_ENCRYPTION_KEY/);
  assert.equal(loadKeyRing({ INTEGRATION_ENCRYPTION_KEY: b64, INTEGRATION_ENCRYPTION_KEY_PREVIOUS: other.toString('base64') }).previous?.length, 32);
  assert.throws(() => loadKeyRing({ INTEGRATION_ENCRYPTION_KEY: b64, INTEGRATION_ENCRYPTION_KEY_PREVIOUS: 'bad' }), /PREVIOUS/);
}

// ================= SSRF: address classification and URL validation =================
for (const ip of ['127.0.0.1', '127.255.255.254', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '100.127.255.255', '0.0.0.0', '0.1.2.3', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255', '192.0.0.1', '192.0.2.5', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9',
  '::1', '::', 'fe80::1', 'febf::1', 'fc00::1', 'fd12:3456:789a::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', '2002:7f00:1::', '2002:a9fe:a9fe::1', '2001:db8::1', '100::1', 'not-an-ip', '1.2.3'])
  assert.equal(isPrivateIp(ip), true, `${ip} must be blocked`);
for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '172.15.255.255', '100.63.255.255', '100.128.0.1', '192.0.1.1', '198.17.255.255', '198.20.0.1', '11.0.0.1', '2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '2002:0808:0808::1', '64:ff9b::808:808'])
  assert.equal(isPrivateIp(ip), false, `${ip} must be allowed`);

assert.deepEqual(normalizeStoreUrl('example.com'), { origin: 'https://example.com', host: 'example.com', basePath: '', baseUrl: 'https://example.com' });
assert.equal(normalizeStoreUrl('  https://Shop.Example.COM/  ').host, 'shop.example.com');
assert.equal(normalizeStoreUrl('https://example.com/shop/').baseUrl, 'https://example.com/shop');
assert.equal(normalizeStoreUrl('https://example.com:443/').host, 'example.com');
assert.equal(normalizeStoreUrl('https://example.com/shop?x=1#frag').baseUrl, 'https://example.com/shop');
assert.equal(normalizeStoreUrl('https://xn--bcher-kva.example/').host, 'xn--bcher-kva.example');
for (const bad of ['', '   ', 'http://example.com', 'https://127.0.0.1', 'https://[::1]/', 'https://localhost', 'https://intranet', 'https://shop.local', 'https://metadata.internal', 'https://user:pw@example.com', 'https://example.com:8443', 'ftp://example.com', 'javascript:alert(1)', 'https://169.254.169.254', 'https://10.0.0.1/shop', 'https://example.com/a b', 'https://' + 'a'.repeat(300) + '.com', 'https://example.com/<script>'])
  assert.throws(() => normalizeStoreUrl(bad), UrlError, `should reject: ${bad}`);
assert.equal(normalizeStoreUrl('https://example.com/%2e%2e/%2e%2e').baseUrl, 'https://example.com', 'encoded dot-segments are normalised away, never kept');
assert.ok(!normalizeStoreUrl('https://example.com/a/../b').baseUrl.includes('..'));
assert.equal(normalizeStoreUrl('http://127.0.0.1:8080', { allowHttp: true }).host, '127.0.0.1:8080');    // tests only

// ================= SSRF: safeRequest blocks private targets, never follows redirects, caps time and size =================
for (const u of ['https://127.0.0.1/', 'https://[::1]/', 'https://169.254.169.254/latest/meta-data/', 'https://10.1.2.3/', 'https://[::ffff:127.0.0.1]/']) await rejects(safeRequest({ url: u, timeoutMs: 3000 }), 'BlockedHostError');
await rejects(safeRequest({ url: 'https://localhost/' , timeoutMs: 3000 }), 'BlockedHostError');                 // hostname that resolves to a private address
await rejects(safeRequest({ url: 'http://example.com/' }), 'UrlError');                                           // plain HTTP refused
await rejects(safeRequest({ url: 'ftp://example.com/' }), 'UrlError');
await rejects(safeRequest({ url: 'not a url' }), 'UrlError');
const local = http.createServer((req, res) => {
  if (req.url === '/big') { res.writeHead(200); res.write('x'.repeat(2000)); res.end('y'.repeat(2000)); }
  else if (req.url === '/slow') { setTimeout(() => { res.writeHead(200); res.end('late'); }, 1500); }
  else if (req.url === '/redirect') { res.writeHead(302, { location: 'http://169.254.169.254/' }); res.end(); }
  else if (req.url === '/hdr') { res.writeHead(200, { 'X-WP-Total': '42', 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ua: req.headers['user-agent'], auth: req.headers.authorization ?? null, enc: req.headers['accept-encoding'] })); }
  else { res.writeHead(200); res.end('ok'); }
});
await new Promise<void>((r) => local.listen(0, '127.0.0.1', r));
const lp = (local.address() as { port: number }).port, L = `http://127.0.0.1:${lp}`;
assert.equal((await safeRequest({ url: `${L}/`, allowPrivate: true })).body, 'ok');
await rejects(safeRequest({ url: `${L}/big`, allowPrivate: true, maxBytes: 1000 }), 'ResponseTooLargeError');
assert.equal((await safeRequest({ url: `${L}/big`, allowPrivate: true, maxBytes: 10_000 })).body.length, 4000);
await rejects(safeRequest({ url: `${L}/slow`, allowPrivate: true, timeoutMs: 300 }));
const red = await safeRequest({ url: `${L}/redirect`, allowPrivate: true });
assert.equal(red.status, 302, 'redirects must be returned, never followed');
const h = await safeRequest({ url: `${L}/hdr`, allowPrivate: true, headers: { authorization: 'Basic x' } });
assert.equal(h.headers['x-wp-total'], '42'); assert.equal(JSON.parse(h.body).enc, 'identity'); assert.match(JSON.parse(h.body).ua, /^Andaza/);
await rejects(safeRequest({ url: 'http://127.0.0.1:1/', allowPrivate: true, timeoutMs: 2000 }));                  // connection refused
local.close();

// ================= settings =================
assert.deepEqual(resolveWooConfig(undefined), DEFAULT_WOO_CONFIG); assert.equal(DEFAULT_WOO_CONFIG.orders_since_days, 180);
assert.deepEqual(resolveWooConfig({ orders_since_days: -5 }), DEFAULT_WOO_CONFIG);                                   // invalid falls back instead of breaking syncs
assert.equal(resolveWooConfig({ orders_since_days: null }).orders_since_days, null);
assert.equal(resolveWooConfig({ default_costs: { delivery: 150 } }).default_costs.delivery, 150);
assert.equal(wooConfigSchema.safeParse({ default_costs: { delivery: -1 } }).success, false);
assert.equal(wooConfigSchema.safeParse({ status_map: { 'Bad Key!': { status: 'rto', payment: 'unpaid' } } }).success, false);
assert.equal(wooConfigSchema.safeParse({ status_map: { shipped: { status: 'nonsense', payment: 'unpaid' } } }).success, false);
assert.equal(wooConfigSchema.safeParse({ sync_interval_hours: 0 }).success, false);
assert.equal(effectiveStatusMap(resolveWooConfig({ status_map: { completed: { status: 'shipped', payment: 'unpaid' }, rto: { status: 'rto', payment: 'unpaid' } } })).completed.status, 'shipped');
assert.equal(effectiveStatusMap(DEFAULT_WOO_CONFIG).processing.payment, 'auto');

// ================= product mapping =================
assert.deepEqual(mapProduct({ id: 10, name: ' Gold  Ring ', sku: ' R-1 ', price: '700', status: 'publish', type: 'simple', categories: [{ name: 'Rings' }, { name: 'x' }], images: [{ src: 'https://x.example/a.jpg' }] }),
  { external_id: 'p:10', name: 'Gold Ring', sku: 'R-1', price: 700, status: 'active', category: 'Rings', image_url: 'https://x.example/a.jpg' });
assert.equal(mapProduct({ id: 11, name: 'Var', type: 'variable', price: '100', status: 'publish' }), null, 'variable parents are not sellable');
assert.equal(mapProduct({ id: 12, name: 'No price', price: '', regular_price: '', status: 'publish', type: 'simple' }), null);
assert.equal(mapProduct({ id: 13, name: 'Reg', price: '', regular_price: '250.5', status: 'publish', type: 'simple' })?.price, 250.5);
assert.equal(mapProduct({ id: 14, name: 'Draft', price: '5', status: 'draft', type: 'simple' })?.status, 'inactive');
assert.equal(mapProduct({ id: 15, name: 'Img', price: '5', status: 'publish', type: 'simple', images: [{ src: 'javascript:alert(1)' }] })?.image_url, null);
assert.equal(mapProduct({ id: 16, name: '', price: '5', type: 'simple' }), null); assert.equal(mapProduct({ name: 'x', price: '5' }), null); assert.equal(mapProduct({ id: 17, name: 'Neg', price: '-5', type: 'simple' }), null);
assert.equal(mapProduct({ id: 18, name: 'x'.repeat(500), price: '1', type: 'simple' })?.name.length, 300);
const parent = { id: 20, name: 'Chain', status: 'publish', categories: [{ name: 'Chains' }], images: [{ src: 'https://x.example/p.jpg' }] };
assert.deepEqual(mapVariation(parent, { id: 21, sku: 'CH-G', price: '300', status: 'publish', attributes: [{ name: 'Color', option: 'Gold' }, { name: 'Size', option: '18in' }] }),
  { external_id: 'v:21', name: 'Chain - Gold / 18in', sku: 'CH-G', price: 300, status: 'active', category: 'Chains', image_url: 'https://x.example/p.jpg' });
assert.equal(mapVariation(parent, { id: 22, price: '5', status: 'publish', attributes: [] })?.name, 'Chain #22');
assert.equal(mapVariation({ ...parent, status: 'draft' }, { id: 23, price: '5', status: 'publish' })?.status, 'inactive', 'variation of an unpublished parent is inactive');
assert.equal(mapVariation(parent, { id: 24, price: '' }), null);

// ================= order mapping =================
const cfg = DEFAULT_WOO_CONFIG;
const base = { id: 100, number: '1001', status: 'completed', currency: 'PKR', date_created_gmt: '2026-11-27T20:30:00', date_paid_gmt: null, total: '1480.00', discount_total: '100.00', shipping_total: '150.00', payment_method: 'cod', customer_id: 7,
  line_items: [{ id: 1, product_id: 10, variation_id: 0, name: 'Ring', quantity: 2, subtotal: '1400.00', total: '1300.00' }, { id: 2, product_id: 20, variation_id: 21, name: 'Chain', quantity: 1, subtotal: '30.00', total: '30.00' }], fee_lines: [{ total: '0.00' }], refunds: [] };
let r = mapOrder(base, { timezone: 'Asia/Karachi', config: cfg }).order!;
assert.equal(r.date, '2026-11-28', 'an order placed at 01:30 Karachi time on the 28th belongs to the 28th');
assert.equal(mapOrder(base, { timezone: 'UTC', config: cfg }).order!.date, '2026-11-27');
assert.equal(mapOrder({ ...base, date_created_gmt: '2026-11-27T20:30:00+00:00' }, { timezone: 'UTC', config: cfg }).order!.date, '2026-11-27');
assert.deepEqual([r.external_id, r.number, r.status, r.payment_status, r.discount, r.shipping_charged, r.refund_amount, r.customer_ref, r.payment_method], ['100', '1001', 'delivered', 'collected', 100, 150, 0, 'woo-customer-7', 'cod']);
assert.deepEqual(r.items.map((i) => [i.external_id, i.product_external_id, i.quantity, i.unit_price]), [['1', 'p:10', 2, 700], ['2', 'v:21', 1, 30]]);
assert.equal(r.items.reduce((s, i) => s + i.quantity * i.unit_price, 0) - r.discount, 1330, 'items minus discount = what the customer paid for goods');
assert.equal(mapOrder({ ...base, customer_id: 0 }, { timezone: 'UTC', config: cfg }).order!.customer_ref, 'guest');
assert.equal(mapOrder({ ...base, line_items: [{ id: 3, product_id: 5, variation_id: 0, name: 'X', quantity: 3, subtotal: '1000.00', total: '1000.00' }] }, { timezone: 'UTC', config: cfg }).order!.items[0].unit_price, 333.33);
assert.equal(mapOrder({ ...base, line_items: [{ id: 3, product_id: 0, variation_id: 0, name: 'Deleted', quantity: 1, subtotal: '5', total: '5' }] }, { timezone: 'UTC', config: cfg }).order!.items[0].product_external_id, null);
// fees: surcharge = revenue (with shipping), negative fee = discount
let f = mapOrder({ ...base, fee_lines: [{ total: '30.00' }] }, { timezone: 'UTC', config: cfg }).order!; assert.equal(f.shipping_charged, 180); assert.equal(f.discount, 100);
f = mapOrder({ ...base, fee_lines: [{ total: '-40.00' }, { total: '10.00' }] }, { timezone: 'UTC', config: cfg }).order!; assert.equal(f.shipping_charged, 150); assert.equal(f.discount, 130);
// refunds
let p = mapOrder({ ...base, refunds: [{ total: '-300.00' }] }, { timezone: 'UTC', config: cfg }).order!; assert.equal(p.refund_amount, 300); assert.equal(p.payment_status, 'partially_refunded');
p = mapOrder({ ...base, refunds: [{ total: '-1480.00' }] }, { timezone: 'UTC', config: cfg }).order!; assert.equal(p.payment_status, 'refunded', 'a full refund is not a sale');
p = mapOrder({ ...base, status: 'processing', refunds: [{ total: '-300.00' }] }, { timezone: 'UTC', config: cfg }).order!; assert.equal(p.payment_status, 'unpaid', 'nothing was collected, so a refund changes nothing');
// status mapping
const st = (status: string, extra = {}, config = cfg) => mapOrder({ ...base, status, ...extra }, { timezone: 'UTC', config });
assert.deepEqual([st('pending').order!.status, st('pending').order!.payment_status], ['pending', 'unpaid']);
assert.deepEqual([st('on-hold').order!.status, st('failed').order!.status, st('cancelled').order!.status], ['pending', 'cancelled', 'cancelled']);
assert.deepEqual([st('refunded').order!.status, st('refunded').order!.payment_status], ['returned', 'refunded']);
assert.deepEqual([st('wc-completed').order!.status], ['delivered'], 'wc- prefix is ignored');
assert.deepEqual([st('processing', { payment_method: 'bacs', date_paid_gmt: '2026-11-27T10:00:00' }).order!.payment_status, st('processing', { payment_method: 'cod', date_paid_gmt: '2026-11-27T10:00:00' }).order!.payment_status, st('processing', { payment_method: 'bacs', date_paid_gmt: null }).order!.payment_status], ['collected', 'unpaid', 'unpaid']);
const custom = st('out-for-delivery'); assert.equal(custom.unmappedStatus, 'out-for-delivery'); assert.deepEqual([custom.order!.status, custom.order!.payment_status], ['confirmed', 'unpaid']);
const mapped = st('out-for-delivery', {}, resolveWooConfig({ status_map: { 'out-for-delivery': { status: 'shipped', payment: 'unpaid' }, rto: { status: 'rto', payment: 'unpaid' } } }));
assert.equal(mapped.unmappedStatus, undefined); assert.equal(mapped.order!.status, 'shipped'); assert.equal(st('rto', {}, resolveWooConfig({ status_map: { rto: { status: 'rto', payment: 'unpaid' } } })).order!.status, 'rto');
for (const s of ['trash', 'auto-draft', 'draft', 'checkout-draft']) assert.deepEqual(st(s), { order: null, skip: 'skipped_status' });
assert.equal(st('completed', { line_items: [] }).skip, 'no_items'); assert.equal(st('completed', { date_created_gmt: 'garbage' }).skip, 'invalid'); assert.equal(st('completed', { date_created_gmt: '' }).skip, 'invalid'); assert.equal(mapOrder({ ...base, id: undefined }, { timezone: 'UTC', config: cfg }).skip, 'invalid');
// default costs follow status
const D = { delivery: 150, cod_fee: 30, rto: 100, return_shipping: 120 };
assert.deepEqual(defaultCostsFor('delivered', 'cod', D), [{ type: 'delivery', amount: 150 }, { type: 'cod_fee', amount: 30 }]);
assert.deepEqual(defaultCostsFor('delivered', 'bacs', D), [{ type: 'delivery', amount: 150 }]);
assert.deepEqual(defaultCostsFor('rto', 'cod', D), [{ type: 'delivery', amount: 150 }, { type: 'rto', amount: 100 }]);
assert.deepEqual(defaultCostsFor('returned', 'cod', D), [{ type: 'delivery', amount: 150 }, { type: 'return_shipping', amount: 120 }]);
assert.deepEqual(defaultCostsFor('pending', 'cod', D), []); assert.deepEqual(defaultCostsFor('cancelled', 'cod', D), []); assert.deepEqual(defaultCostsFor('delivered', 'cod', {}), []);
assert.deepEqual(st('completed', {}, resolveWooConfig({ default_costs: D })).order!.default_costs.map((c) => c.type), ['delivery', 'cod_fee']);

// ================= WooCommerce client against a mock store =================
type Mode = { auth: 'basic' | 'query-only' | 'reject' | 'forbidden'; pretty: boolean; fail500: number; fail429: number; badJson: boolean; redirect: boolean; seen: string[] };
const mode: Mode = { auth: 'basic', pretty: true, fail500: 0, fail429: 0, badJson: false, redirect: false, seen: [] };
const products = Array.from({ length: 250 }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, price: '10', status: 'publish', type: 'simple' }));
const store = http.createServer((req, res) => {
  const u = new URL(req.url!, 'http://x'); const q = u.searchParams;
  const path = u.pathname.startsWith('/wp-json/wc/v3/') ? u.pathname.slice('/wp-json/wc/v3/'.length) : u.pathname === '/' && q.get('rest_route') ? q.get('rest_route')!.replace('/wc/v3/', '') : null;
  const sendJson = (code: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
  mode.seen.push(`${path ?? u.pathname}|${req.headers.authorization ? 'header' : q.get('consumer_key') ? 'query' : 'none'}|${q.get('modified_after') ?? ''}`);
  if (mode.redirect) { res.writeHead(301, { location: 'https://www.example.com/' }); return res.end(); }
  if (path === null) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<html>not found</html>'); }
  if (!mode.pretty && u.pathname.startsWith('/wp-json')) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<html>404</html>'); }
  if (mode.fail429 > 0) { mode.fail429--; res.writeHead(429, { 'retry-after': '0' }); return res.end(); }
  if (mode.fail500 > 0) { mode.fail500--; res.writeHead(500); return res.end('boom'); }
  const hasKeys = (req.headers.authorization === 'Basic ' + Buffer.from('ck_good:cs_good').toString('base64')) || (q.get('consumer_key') === 'ck_good' && q.get('consumer_secret') === 'cs_good');
  const okAuth = mode.auth === 'basic' ? hasKeys : mode.auth === 'query-only' ? q.get('consumer_key') === 'ck_good' && q.get('consumer_secret') === 'cs_good' : false;
  if (mode.auth === 'forbidden' && hasKeys) return sendJson(403, { code: 'woocommerce_rest_cannot_view' });
  if (!okAuth) return sendJson(401, { code: 'woocommerce_rest_authentication_error' });
  if (mode.badJson) { res.writeHead(200); return res.end('<html>maintenance</html>'); }
  if (path === 'settings/general/woocommerce_currency') return sendJson(200, { id: 'woocommerce_currency', value: 'pkr' });
  if (path.startsWith('products')) { const per = Number(q.get('per_page') ?? 10), page = Number(q.get('page') ?? 1); return sendJson(200, products.slice((page - 1) * per, page * per), { 'x-wp-total': String(products.length), 'x-wp-totalpages': String(Math.ceil(products.length / per)) }); }
  if (path.startsWith('orders')) return sendJson(200, [], { 'x-wp-total': '37', 'x-wp-totalpages': '37' });
  return sendJson(404, { code: 'rest_no_route' });
});
await new Promise<void>((r) => store.listen(0, '127.0.0.1', r));
const SB = `http://127.0.0.1:${(store.address() as { port: number }).port}`;
const sleeps: number[] = [];
const mk = (key = 'ck_good', secret = 'cs_good', extra = {}) => createWooClient({ baseUrl: SB, key, secret, request: safeRequest, allowPrivate: true, sleep: async (ms) => { sleeps.push(ms); }, ...extra });
const reset = (m: Partial<Mode> = {}) => { Object.assign(mode, { auth: 'basic', pretty: true, fail500: 0, fail429: 0, badJson: false, redirect: false, seen: [] }, m); sleeps.length = 0; };

reset(); assert.deepEqual(await mk().inspect(), { currency: 'PKR', productCount: 250, orderCount: 37 }); assert.ok(mode.seen.every((s) => s.includes('|header|')), 'the first attempt uses the Authorization header');
reset(); const bad = await rejects(mk('ck_bad', 'cs_bad').inspect()); assert.ok(bad instanceof WooError && bad.kind === 'auth' && bad.needsAttention && /rejected the API keys/.test(bad.message)); assert.ok(mode.seen.some((s) => s.includes('|query|')), 'a rejected header triggers one retry with query-string keys');
assert.ok(!bad.message.includes('cs_bad') && !bad.message.includes('ck_bad'), 'error must not echo credentials');
reset({ auth: 'query-only' }); assert.equal((await mk().inspect()).currency, 'PKR');                                                  // hosts that strip the Authorization header
reset({ pretty: false }); assert.equal((await mk().inspect()).productCount, 250); assert.ok(mode.seen.some((s) => s.startsWith('/') || s.includes('products')), 'plain permalinks use ?rest_route=');
reset({ auth: 'forbidden' }); const fb = await rejects(mk().inspect()); assert.ok(fb instanceof WooError && fb.kind === 'forbidden' && /Read access/.test(fb.message));
reset({ fail500: 2 }); assert.equal((await mk().inspect()).orderCount, 37); assert.equal(sleeps.length, 2, 'two 500s are retried with backoff');
reset({ fail500: 99 }); const sv = await rejects(mk().inspect()); assert.ok(sv instanceof WooError && sv.kind === 'server' && !sv.needsAttention, 'a persistent 500 is "try later", not "ask the user"');
reset({ fail429: 1 }); assert.equal((await mk().inspect()).productCount, 250);
reset({ badJson: true }); const bj = await rejects(mk().inspect()); assert.ok(bj instanceof WooError && bj.kind === 'invalid_response');
reset({ redirect: true }); const rd = await rejects(mk().inspect()); assert.ok(rd instanceof WooError && rd.kind === 'invalid_response' && /redirected/.test(rd.message));
reset(); const nf = await rejects(createWooClient({ baseUrl: SB + '/nothing-here', key: 'ck_good', secret: 'cs_good', request: safeRequest, allowPrivate: true, sleep: async () => {} }).inspect()); assert.ok(nf instanceof WooError && nf.kind === 'not_found' && nf.needsAttention);
const dead = await rejects(createWooClient({ baseUrl: 'http://127.0.0.1:1', key: 'a', secret: 'b', request: safeRequest, allowPrivate: true, sleep: async (ms) => { sleeps.push(ms); }, timeoutMs: 1000 }).inspect()); assert.ok(dead instanceof WooError && dead.kind === 'network');
const blocked = await rejects(createWooClient({ baseUrl: 'https://169.254.169.254', key: 'a', secret: 'b', request: safeRequest }).inspect()); assert.ok(blocked instanceof WooError && blocked.kind === 'blocked' && blocked.needsAttention, 'production client path refuses internal addresses');
reset(); const pg = mk(); const p1 = await pg.listProducts({ page: 1 }), p3 = await pg.listProducts({ page: 3 });
assert.deepEqual([p1.data.length, p1.total, p1.totalPages, p3.data.length], [100, 250, 3, 50]);
reset(); await mk().listProducts({ page: 1, modifiedAfter: '2026-11-01T00:00:00' }); assert.ok(mode.seen.some((s) => s.endsWith('|2026-11-01T00:00:00')), 'modified_after is sent');
store.close();
console.log('all integration library tests passed');
process.exit(0);
