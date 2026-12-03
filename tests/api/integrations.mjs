// End-to-end: real sync engine + service layer, against a mock WooCommerce store, writing through the real API layer (PostgREST + RLS).
import crypto from 'node:crypto';
import { createIntegrationService, ServiceError } from '../../src/lib/integrations/service.ts';
import { safeRequest } from '../../src/lib/integrations/ssrf.ts';
import { aadFor, decryptJson } from '../../src/lib/integrations/crypto.ts';
import { adminClient, createUser, deleteUser, startProxy, userClient } from './harness.mjs';
import { buildStore, startWooMock, toIso } from './woo-mock.mjs';

const A = 'aaaaaaaa-5555-0000-0000-00000000000a', B = 'bbbbbbbb-6666-0000-0000-00000000000b';
const results = []; const check = (n, ok, d) => { results.push(!!ok); if (!ok) console.error(`  FAIL: ${n}${d ? ` (${d})` : ''}`); };
const code = async (p) => { try { await p; return null; } catch (e) { return e instanceof ServiceError ? e.code : `other:${e.message}`; } };
const rows = async (q) => (await q).data ?? [];
const karachi = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso + 'Z'));

const proxy = await startProxy();
let mock, mock2;
try {
  deleteUser(A); deleteUser(B); createUser(A, 'ann@t.invalid', 'Ann'); createUser(B, 'bob@t.invalid', 'Bob');
  const admin = adminClient(), a = userClient(A), b = userClient(B);
  const keys = { current: crypto.randomBytes(32) };
  const svc = createIntegrationService({ admin, request: safeRequest, keys, allowInsecure: true, sleep: async () => {} });
  const strict = createIntegrationService({ admin, request: safeRequest, keys });        // production rules
  const mkProject = async (c, uid, name, cur, tz) => (await c.from('projects').insert({ user_id: uid, name, currency: cur, timezone: tz }).select('id').single()).data.id;
  const PA = await mkProject(a, A, 'Shop PKR', 'PKR', 'Asia/Karachi'), PU = await mkProject(a, A, 'Shop USD', 'USD', 'UTC'), PB = await mkProject(b, B, 'Shop EUR', 'EUR', 'Europe/Berlin');
  const now = Date.now();
  const fx = buildStore({ now });
  mock = await startWooMock(fx);
  const T = (o = {}) => ({ userId: A, projectId: PA, storeUrl: mock.url, key: 'ck_good', secret: 'cs_good', ...o });

  // ================= test connection =================
  const good = await svc.testWoo(T());
  check('test connection reports currency, match and sizes', good.currency === 'PKR' && good.currencyMatches && good.productCount === fx.products.length && good.orderCount === fx.orders.length, JSON.stringify(good));
  check('wrong keys are reported as an auth error', (await code(svc.testWoo(T({ key: 'ck_bad', secret: 'cs_bad' })))) === 'auth');
  for (const url of [mock.url, 'https://127.0.0.1', 'https://localhost', 'https://169.254.169.254', 'ftp://shop.example']) check(`production rules refuse ${url}`, (await code(strict.testWoo(T({ storeUrl: url })))) === 'invalid_url');
  check("B cannot test against A's project", (await code(svc.testWoo({ ...T(), userId: B }))) === 'not_found');
  const usd = await svc.testWoo(T({ projectId: PU }));
  check('currency mismatch is detected', usd.currency === 'PKR' && usd.currencyMatches === false && usd.projectCurrency === 'USD');
  check('connecting a store in a different currency is refused', (await code(svc.connectWoo(T({ projectId: PU })))) === 'currency_mismatch');
  check('...and creates nothing', (await admin.from('integrations').select('id', { count: 'exact', head: true }).eq('project_id', PU)).count === 0);
  let limited = 0; for (let i = 0; i < 14; i++) if ((await code(svc.testWoo({ userId: B, projectId: PB, storeUrl: mock.url, key: 'x', secret: 'y' }))) === 'rate_limited') limited++;
  check('testing is rate limited per user', limited >= 3, `${limited} limited`);

  // ================= connect and credential secrecy =================
  const conn = await svc.connectWoo(T({ displayName: 'My Woo Store' }));
  const IID = conn.id;
  const sec = (await admin.from('integration_secrets').select('*').eq('integration_id', IID).single()).data;
  check('credentials are stored encrypted', sec.ciphertext.startsWith('v1.') && !sec.ciphertext.includes('ck_good') && !sec.ciphertext.includes('cs_good'));
  check('they decrypt only for their own integration', decryptJson(sec.ciphertext, keys, aadFor(IID)).value.consumer_secret === 'cs_good' && (() => { try { decryptJson(sec.ciphertext, keys, aadFor('other')); return false; } catch { return true; } })());
  check('the browser cannot read credentials', !!(await a.from('integration_secrets').select('*')).error && !!(await b.from('integration_secrets').select('*')).error);
  const aInt = await rows(a.from('integrations').select('*'));
  check('owner sees the integration and no credential field anywhere', aInt.length === 1 && aInt[0].status === 'connected' && aInt[0].display_name === 'My Woo Store' && !JSON.stringify(aInt).includes('cs_good') && !JSON.stringify(aInt).includes('v1.'));
  check("B sees none of A's integrations", (await rows(b.from('integrations').select('*'))).length === 0);
  check('users cannot create or change integrations directly', !!(await a.from('integrations').insert({ user_id: A, project_id: PA, provider: 'woocommerce', display_name: 'x', external_account_id: 'evil.example' })).error && !!(await a.from('integrations').update({ status: 'connected' }).eq('id', IID)).error && !!(await a.rpc('sync_upsert_products', { p_integration_id: IID, p_items: [] })).error);
  check('the same store cannot be connected twice', (await code(svc.connectWoo(T()))) === 'already_connected');

  // ================= first sync =================
  const r1 = await svc.sync({ userId: A, integrationId: IID, mode: 'incremental', trigger: 'connect', budgetMs: 120000 });
  check('first sync succeeds', r1.status === 'success' && r1.done, JSON.stringify(r1).slice(0, 300));
  const prods = await rows(a.from('products').select('*').eq('project_id', PA).range(0, 999));
  check('products: 230 simple + 12 variations imported (variable parents are not sellable)', prods.length === 242 && prods.every((p) => p.source === 'woocommerce' && p.integration_id === IID), `${prods.length}`);
  const p3 = prods.find((p) => p.external_id === 'p:3');
  check('product fields mapped (price, sku, category, status)', p3.selling_price === 40 && p3.sku === 'SKU-3' && p3.category === 'Rings' && p3.status === 'active', JSON.stringify(p3));
  check('variations named from their attributes', prods.find((p) => p.external_id === 'v:2001').name === 'Variable 1 - S' && prods.find((p) => p.external_id === 'v:2012').selling_price === 450);
  check('unpublished products are imported as inactive', prods.filter((p) => p.status === 'inactive').length === 5);
  const orders = await rows(a.from('orders').select('*').eq('project_id', PA).range(0, 999));
  check(`orders: ${fx.expectedImported} imported`, orders.length === fx.expectedImported && r1.stats.orders.inserted === fx.expectedImported, `${orders.length}`);
  check('skipped orders are counted by reason', r1.stats.orders.skipped_currency === 1 && r1.stats.orders.skipped_status === 1 && r1.stats.orders.skipped_no_items === 1 && r1.stats.orders.skipped_invalid === 1 && r1.stats.orders.failed === 0, JSON.stringify(r1.stats.orders));
  check('a wrong-currency order is never imported', !orders.some((o) => o.external_id === String(fx.flags.usd)));
  check('unknown store statuses are reported, not hidden', r1.stats.unmapped.includes('out-for-delivery'));
  const byNum = Object.fromEntries(orders.map((o) => [o.order_ref, o]));
  const rawByNum = Object.fromEntries(fx.orders.map((o) => [String(o.id), o]));
  check('delivered + collected / processing unpaid / pending / refunded / custom status', [['5000', 'delivered', 'collected'], ['5001', 'confirmed', 'unpaid'], ['5002', 'pending', 'unpaid'], ['5005', 'returned', 'refunded'], ['5007', 'confirmed', 'unpaid']].every(([n, s, p]) => byNum[n]?.status === s && byNum[n]?.payment_status === p), JSON.stringify(['5000', '5001', '5002', '5005', '5007'].map((n) => [byNum[n]?.status, byNum[n]?.payment_status])));
  check('order dates follow the project time zone', orders.every((o) => o.order_date === karachi(rawByNum[o.order_ref].date_created_gmt)));
  check('fees become discount/shipping, refunds are recorded', byNum['9005'].discount === 30 && byNum['9005'].shipping_charged === 150 && byNum['9006'].payment_status === 'refunded' && byNum['9006'].refund_amount === 180 && byNum['9007'].payment_status === 'partially_refunded' && byNum['9007'].refund_amount === 30);
  check('customers are referenced without personal data', byNum['5000'].customer_ref === 'woo-customer-5000' && byNum['5001'].customer_ref === 'guest');
  const items = await rows(a.from('order_items').select('*').eq('project_id', PA).range(0, 999));
  check('no costs known yet: every imported line is pending with cost 0', items.length > 300 && items.every((i) => i.cost_pending && i.unit_cost_snapshot === 0));
  check('no default costs were invented', (await rows(a.from('order_costs').select('id').eq('project_id', PA))).length === 0);
  const st1 = (await rows(a.from('integrations').select('*')))[0];
  check('integration state after the sync', st1.last_sync_status === 'success' && st1.last_error === null && st1.sync_state.phase === 'idle' && !!st1.sync_state.orders_cursor && !!st1.sync_state.products_cursor && st1.sync_lock_until === null);
  const runs1 = await rows(a.from('sync_runs').select('*').eq('integration_id', IID));
  check('sync history recorded', runs1.length === 1 && runs1[0].status === 'success' && runs1[0].trigger === 'connect' && runs1[0].stats.orders.inserted === fx.expectedImported && runs1[0].duration_ms >= 0);

  // ================= incremental sync =================
  const r2 = await svc.sync({ userId: A, integrationId: IID, trigger: 'manual', budgetMs: 120000 });
  check('a second sync with no changes imports nothing and duplicates nothing', r2.status === 'success' && r2.stats.orders.inserted === 0 && r2.stats.orders.updated === 0 && r2.stats.products.inserted === 0 && (await rows(a.from('orders').select('id').eq('project_id', PA).range(0, 999))).length === fx.expectedImported, JSON.stringify(r2.stats));
  const nowIso = () => toIso(Date.now());
  const o5001 = fx.orders.find((o) => o.id === 5001), o5000 = fx.orders.find((o) => o.id === 5000);
  o5001.status = 'completed'; o5001.date_modified_gmt = nowIso();
  o5000.refunds = [{ id: 9, total: '-50.00' }]; o5000.date_modified_gmt = nowIso();
  fx.orders.push({ ...fx.orders[0], id: 9100, number: '9100', status: 'completed', date_created_gmt: nowIso(), date_modified_gmt: nowIso(), refunds: [], line_items: [{ id: 91001, product_id: 3, variation_id: 0, name: 'New', quantity: 1, subtotal: '40.00', total: '40.00' }], total: '190.00' });
  fx.products.find((p) => p.id === 3).price = '45'; fx.products.find((p) => p.id === 3).date_modified_gmt = nowIso();
  fx.variations[1001][0].price = '999'; fx.variations[1001][0].date_modified_gmt = nowIso(); fx.products.find((p) => p.id === 1001).date_modified_gmt = nowIso();
  const r3 = await svc.sync({ userId: A, integrationId: IID, trigger: 'manual', budgetMs: 120000 });
  check('incremental sync picks up exactly the changes', r3.status === 'success' && r3.stats.orders.inserted === 1 && r3.stats.orders.updated === 2 && r3.stats.products.updated >= 2, JSON.stringify(r3.stats));
  const o2 = Object.fromEntries((await rows(a.from('orders').select('*').eq('project_id', PA).range(0, 999))).map((o) => [o.order_ref, o]));
  check('status change, refund and new order are reflected', o2['5001'].status === 'delivered' && o2['5001'].payment_status === 'collected' && o2['5000'].payment_status === 'partially_refunded' && o2['5000'].refund_amount === 50 && !!o2['9100']);
  const prods2 = await rows(a.from('products').select('*').eq('project_id', PA).range(0, 999));
  check('product and variation price changes are reflected', prods2.find((p) => p.external_id === 'p:3').selling_price === 45 && prods2.find((p) => p.external_id === 'v:2001').selling_price === 999);

  // ================= product costs: pending lines, stable history =================
  const pid3 = prods2.find((p) => p.external_id === 'p:3').id;
  const costsFor = (c) => [{ key: 'sourcing', basis: 'fixed', value: c }];
  const KEYS = ['sourcing', 'packaging', 'insert', 'other'];
  check('saving product costs works', !(await a.rpc('replace_product_costs', { p_product_id: pid3, p_keys: KEYS, p_costs: costsFor(4) })).error);
  const li = async () => await rows(a.from('order_items').select('*').eq('project_id', PA).range(0, 999));
  let l3 = (await li()).filter((i) => i.product_id === pid3);
  check('lines of that product are costed and no longer pending; other products stay pending', l3.length >= 3 && l3.every((i) => !i.cost_pending && i.unit_cost_snapshot === 4) && (await li()).some((i) => i.cost_pending && i.product_id !== pid3));
  await a.rpc('replace_product_costs', { p_product_id: pid3, p_keys: KEYS, p_costs: costsFor(6) });
  check('changing the cost later does not rewrite history', (await li()).filter((i) => i.product_id === pid3).every((i) => i.unit_cost_snapshot === 4));
  fx.orders.find((o) => o.id === 9005).date_modified_gmt = nowIso();
  await svc.sync({ userId: A, integrationId: IID, trigger: 'manual', budgetMs: 120000 });
  check('a re-sync of an order keeps its cost snapshot', (await li()).filter((i) => i.product_id === pid3).every((i) => i.unit_cost_snapshot === 4));
  const applied = await a.rpc('apply_costs_to_past_orders', { p_product_id: pid3 });
  check('"apply costs to past orders" is explicit and re-costs the history', applied.data >= 3 && (await li()).filter((i) => i.product_id === pid3).every((i) => i.unit_cost_snapshot === 6));

  // ================= settings, default costs, status mapping, full resync =================
  check('invalid settings are rejected', (await code(svc.updateSettings({ userId: A, integrationId: IID, config: { default_costs: { delivery: -1 } } }))) === 'invalid_settings');
  check("B cannot change A's settings", (await code(svc.updateSettings({ userId: B, integrationId: IID, displayName: 'hijack' }))) === 'not_found');
  const oid5000 = o2['5000'].id;
  check('a manual cost can be set on an imported order', !(await a.rpc('set_order_costs', { p_order_id: oid5000, p_costs: [{ type: 'delivery', amount: 0 }] })).error);
  await svc.updateSettings({ userId: A, integrationId: IID, displayName: 'Renamed store', config: { orders_since_days: 180, sync_interval_hours: 24, default_costs: { delivery: 150, cod_fee: 30, rto: 100, return_shipping: 120 }, status_map: { 'out-for-delivery': { status: 'shipped', payment: 'unpaid' } } } });
  fx.products.splice(fx.products.findIndex((p) => p.id === 41), 1);                   // product deleted in the store
  const r4 = await svc.sync({ userId: A, integrationId: IID, mode: 'full', trigger: 'full', budgetMs: 120000 });
  check('full resync succeeds and updates existing orders without duplicating', r4.status === 'success' && r4.stats.orders.inserted === 0 && r4.stats.orders.updated >= fx.expectedImported, JSON.stringify(r4.stats.orders));
  check('a product removed from the store is deactivated, not deleted', r4.stats.products.deactivated === 1 && (await rows(a.from('products').select('status').eq('project_id', PA).eq('external_id', 'p:41')))[0].status === 'inactive');
  const o3 = Object.fromEntries((await rows(a.from('orders').select('*').eq('project_id', PA).range(0, 999))).map((o) => [o.order_ref, o]));
  const oc = await rows(a.from('order_costs').select('*').eq('project_id', PA).range(0, 999));
  const costOf = (num, type) => oc.find((c) => c.order_id === o3[num].id && c.cost_type === type);
  check('default costs follow the order status (delivered COD gets delivery + COD fee)', costOf('9007', 'delivery')?.amount === 150 && costOf('9007', 'cod_fee')?.amount === 30 && costOf('9007', 'delivery').source === 'default');
  check('a custom status mapped to "shipped" gets the delivery default', o3['5007'].status === 'shipped' && costOf('5007', 'delivery')?.amount === 150);
  check('pending/cancelled orders get no default costs', !oc.some((c) => c.order_id === o3['5002'].id) && !oc.some((c) => c.order_id === o3['5004'].id));
  check('a manual cost survives the full resync', costOf('5000', 'delivery')?.amount === 0 && costOf('5000', 'delivery').source === 'manual');
  check('cost snapshots survive the full resync', (await li()).filter((i) => i.product_id === pid3).every((i) => i.unit_cost_snapshot === 6));
  check('no unmapped statuses remain after mapping', r4.stats.unmapped.length === 0);

  // ================= resumable sync and locking (second project and store) =================
  const PA2 = await mkProject(a, A, 'Shop PKR 2', 'PKR', 'Asia/Dubai');
  const fx2 = buildStore({ now, orders: 250, simple: 60 });
  mock2 = await startWooMock(fx2, { validKeys: [['ck2', 'cs2']] });
  const c2 = await svc.connectWoo({ userId: A, projectId: PA2, storeUrl: mock2.url, key: 'ck2', secret: 'cs2' });
  let res, runs = 0, partials = 0, lockOk = true;
  do {
    res = await svc.sync({ userId: A, integrationId: c2.id, trigger: 'manual', budgetMs: 120000, maxPages: 1 }); runs++;
    if (!res.done) partials++;
    lockOk = lockOk && (await admin.from('integrations').select('sync_lock_until').eq('id', c2.id).single()).data.sync_lock_until === null;
  } while (!res.done && runs < 30);
  const o2b = await rows(a.from('orders').select('*').eq('project_id', PA2).range(0, 999));
  check('a sync limited to 1 page per run resumes until complete', res.status === 'success' && runs >= 3 && partials === runs - 1, `runs=${runs} partials=${partials}`);
  check('resumed sync imports every order exactly once', o2b.length === fx2.expectedImported && new Set(o2b.map((o) => o.external_id)).size === o2b.length && (await rows(a.from('products').select('id').eq('project_id', PA2).range(0, 999))).length === 72);
  check('the lock is released after every run', lockOk);
  check('a project has its own time zone', o2b.every((o) => o.order_date === new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(fx2.orders.find((x) => String(x.id) === o.order_ref).date_created_gmt + 'Z'))));
  check('every run is in the history', (await rows(a.from('sync_runs').select('id').eq('integration_id', c2.id))).length === runs);
  mock2.st.delayMs = 200;
  const [x, y] = await Promise.all([svc.sync({ userId: A, integrationId: c2.id, trigger: 'manual', budgetMs: 60000 }), svc.sync({ userId: A, integrationId: c2.id, trigger: 'manual', budgetMs: 60000 })]);
  mock2.st.delayMs = 0;
  check('two simultaneous syncs: one runs, one is told it is locked', [x.status, y.status].includes('locked') && [x.status, y.status].some((s) => s === 'success'), `${x.status}/${y.status}`);

  // ================= failures: bad keys, currency change, recovery =================
  const before = o2b.length;
  mock2.st.reject = true;
  const bad = await svc.sync({ userId: A, integrationId: c2.id, trigger: 'manual', budgetMs: 60000 });
  const stBad = (await rows(a.from('integrations').select('*').eq('id', c2.id)))[0];
  check('rejected keys: error, needs attention, clear message', bad.status === 'error' && bad.needsAttention && stBad.status === 'needs_attention' && /rejected the API keys/.test(stBad.last_error) && stBad.last_sync_status === 'error');
  check('failed sync keeps all imported data', (await rows(a.from('orders').select('id').eq('project_id', PA2).range(0, 999))).length === before);
  mock2.st.reject = false; mock2.st.valid.add('ck_new:cs_new');
  check('reconnect with the same keys fails while the store rejects them', (await code(svc.reconnectWoo({ userId: A, integrationId: c2.id, key: 'ck_old', secret: 'cs_old' }))) === 'auth');
  await svc.reconnectWoo({ userId: A, integrationId: c2.id, key: 'ck_new', secret: 'cs_new' });
  const sec2 = (await admin.from('integration_secrets').select('ciphertext').eq('integration_id', c2.id).single()).data.ciphertext;
  check('new keys replace the old ones and the integration recovers', decryptJson(sec2, keys, aadFor(c2.id)).value.consumer_key === 'ck_new' && (await svc.sync({ userId: A, integrationId: c2.id, trigger: 'manual', budgetMs: 60000 })).status === 'success' && (await rows(a.from('integrations').select('status').eq('id', c2.id)))[0].status === 'connected');
  mock2.st.currency = 'USD';
  const cur = await svc.sync({ userId: A, integrationId: c2.id, trigger: 'manual', budgetMs: 60000 });
  check("a store that changes currency is blocked, nothing is imported", cur.status === 'error' && cur.needsAttention && /USD/.test(cur.error) && (await rows(a.from('orders').select('id').eq('project_id', PA2).range(0, 999))).length === before);
  mock2.st.currency = 'PKR';
  check('syncing resumes when the currency is right again', (await svc.sync({ userId: A, integrationId: c2.id, trigger: 'manual', budgetMs: 60000 })).status === 'success');

  // ================= disconnect keeps history; reconnect resumes =================
  const cntP = (await rows(a.from('products').select('id').eq('project_id', PA).range(0, 999))).length, cntO = (await rows(a.from('orders').select('id').eq('project_id', PA).range(0, 999))).length;
  check("B cannot disconnect A's integration", (await code(svc.disconnect({ userId: B, integrationId: IID }))) === 'not_found');
  await svc.disconnect({ userId: A, integrationId: IID });
  const dis = (await rows(a.from('integrations').select('*').eq('id', IID)))[0];
  check('disconnect: credentials deleted, status disconnected, lock cleared', dis.status === 'disconnected' && !!dis.disconnected_at && (await admin.from('integration_secrets').select('integration_id').eq('integration_id', IID)).data.length === 0);
  check('disconnect keeps every imported product, order and line', (await rows(a.from('products').select('id').eq('project_id', PA).range(0, 999))).length === cntP && (await rows(a.from('orders').select('id').eq('project_id', PA).range(0, 999))).length === cntO && (await li()).length > 300);
  const noSync = await svc.sync({ userId: A, integrationId: IID, trigger: 'manual', budgetMs: 60000 });
  check('a disconnected integration refuses to sync', noSync.status === 'error' && /disconnected/.test(noSync.error));
  check('the project keeps its currency while it has integrations', !!(await a.from('projects').update({ currency: 'USD' }).eq('id', PA)).error);
  fx.orders.find((o) => o.id === 5002).status = 'completed'; fx.orders.find((o) => o.id === 5002).date_modified_gmt = nowIso();
  const re = await svc.connectWoo(T());
  check('connecting the same store again reuses the integration and its history', re.id === IID && (await rows(a.from('integrations').select('status,sync_state').eq('id', IID)))[0].status === 'connected');
  const r5 = await svc.sync({ userId: A, integrationId: IID, trigger: 'manual', budgetMs: 120000 });
  const o5 = Object.fromEntries((await rows(a.from('orders').select('*').eq('project_id', PA).range(0, 999))).map((o) => [o.order_ref, o]));
  check('after reconnecting, changes made while disconnected are picked up (cursor kept)', r5.status === 'success' && o5['5002'].status === 'delivered' && r5.stats.orders.inserted === 0, JSON.stringify(r5.stats.orders));

  // ================= imported data belongs to the integration; users keep their own tools =================
  check('users cannot edit or delete imported products and orders', !!(await a.from('products').update({ name: 'x' }).eq('id', pid3)).error && !!(await a.from('orders').delete().eq('id', oid5000)).error && !!(await a.from('orders').update({ status: 'cancelled' }).eq('id', oid5000)).error);
  const camp = (await a.from('campaigns').insert({ user_id: A, project_id: PA, name: 'Camp' }).select('id').single()).data.id;
  check('users can tag an imported order with a campaign and set its costs', !(await a.from('orders').update({ campaign_id: camp }).eq('id', oid5000)).error && !(await a.rpc('set_order_costs', { p_order_id: oid5000, p_costs: [{ type: 'other', amount: 12 }] })).error);
  check('manual orders still work next to imported ones', !(await a.rpc('save_order', { p_project_id: PA, p_id: null, p_order: { order_ref: 'MANUAL-1', order_date: '2026-11-01' }, p_items: [{ product_name: 'm', quantity: 1, unit_price: 5 }], p_costs: [] })).error);
  check('...but an imported order cannot be edited through save_order', !!(await a.rpc('save_order', { p_project_id: PA, p_id: oid5000, p_order: { order_ref: '5000', order_date: '2026-11-01' }, p_items: [{ product_name: 'm', quantity: 1, unit_price: 5 }], p_costs: [] })).error);

  // ================= deleting a project removes its integrations and data =================
  await a.from('projects').delete().eq('id', PA2);
  check('deleting a project removes its integration, credentials, history and data', (await admin.from('integrations').select('id').eq('id', c2.id)).data.length === 0 && (await admin.from('integration_secrets').select('integration_id').eq('integration_id', c2.id)).data.length === 0 && (await admin.from('sync_runs').select('id').eq('integration_id', c2.id)).data.length === 0 && (await admin.from('orders').select('id').eq('project_id', PA2)).data.length === 0);
  check("...and does not touch the user's other project", (await rows(a.from('orders').select('id').eq('project_id', PA).range(0, 999))).length > 300);
} finally {
  try { deleteUser(A); deleteUser(B); } catch { /* ignore */ }
  mock?.stop(); mock2?.stop(); proxy.close();
}
const failed = results.filter((x) => !x).length;
console.log(`${results.length - failed}/${results.length} integration checks passed`);
process.exit(failed ? 1 : 0);
