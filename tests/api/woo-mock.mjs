// A realistic mock WooCommerce store for sync tests. Behaves like wc/v3: pagination headers, modified_after / after filters,
// orderby=modified, variations, Basic or query-string auth, settings/currency. Order flags let tests predict the exact outcome.
import http from 'node:http';

const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
export function buildStore({ now, orders: n = 320, simple = 230 }) {
  const products = [], variations = {}, orders = [];
  for (let id = 1; id <= simple; id++) products.push({ id, name: `Product ${id}`, sku: `SKU-${id}`, price: String(10 + (id % 50) * 10), regular_price: String(10 + (id % 50) * 10), status: id % 40 === 0 ? 'draft' : 'publish', type: 'simple', categories: [{ name: id % 2 ? 'Rings' : 'Chains' }], images: [{ src: `https://shop.example/img/${id}.jpg` }], date_modified_gmt: iso(now - 90 * 864e5) });
  for (let k = 0; k < 3; k++) {
    const pid = 1001 + k; variations[pid] = [];
    products.push({ id: pid, name: `Variable ${k + 1}`, sku: '', price: '', regular_price: '', status: 'publish', type: 'variable', categories: [{ name: 'Sets' }], images: [], variations: [], date_modified_gmt: iso(now - 90 * 864e5) });
    for (let v = 0; v < 4; v++) { const vid = 2001 + k * 4 + v; products[products.length - 1].variations.push(vid); variations[pid].push({ id: vid, sku: `VAR-${vid}`, price: String(300 + v * 50), regular_price: String(300 + v * 50), status: 'publish', attributes: [{ name: 'Size', option: ['S', 'M', 'L', 'XL'][v] }], image: { src: '' }, date_modified_gmt: iso(now - 90 * 864e5) }); }
  }
  const price = (pid) => Number(products.find((p) => p.id === pid)?.price ?? 0);
  const STATUSES = ['completed', 'processing', 'pending', 'on-hold', 'cancelled', 'refunded', 'failed', 'out-for-delivery'];
  const mkOrder = (id, createdMs, status, lines, extra = {}) => {
    const sub = lines.reduce((s, l) => s + Number(l.subtotal), 0);
    return { id, number: String(id), status, currency: 'PKR', date_created_gmt: iso(createdMs), date_modified_gmt: iso(createdMs + 30 * 60e3), date_paid_gmt: null, total: (sub + 150).toFixed(2), discount_total: '0.00', shipping_total: '150.00', payment_method: 'cod', customer_id: id % 3 ? id : 0, line_items: lines, fee_lines: [], refunds: [], ...extra };
  };
  const line = (id, pid, vid, qty) => { const unit = vid ? 300 + ((vid - 2001) % 4) * 50 : price(pid); return { id, product_id: pid, variation_id: vid, name: `Line ${id}`, quantity: qty, subtotal: (unit * qty).toFixed(2), total: (unit * qty).toFixed(2) }; };
  for (let i = 0; i < n; i++) {
    const id = 5000 + i, created = now - (n - i) * 6 * 3600e3;
    const lines = [line(id * 10 + 1, (i * 7) % simple + 1, 0, 1 + (i % 3))];
    if (i % 5 === 0) lines.push(line(id * 10 + 2, 1001 + (i % 3), 2001 + (i % 12), 1)); // variations (variation_id belongs to its own parent below)
    if (i % 5 === 0) { const vid = 2001 + (i % 12); lines[1].product_id = 1001 + Math.floor((vid - 2001) / 4); lines[1].variation_id = vid; lines[1] = line(id * 10 + 2, lines[1].product_id, vid, 1); }
    orders.push(mkOrder(id, created, STATUSES[i % 8], lines, { payment_method: i % 2 ? 'cod' : 'bacs', date_paid_gmt: i % 2 ? null : iso(created + 600e3) }));
  }
  const L = (n2) => [line(n2 * 10 + 1, 3, 0, 1)];
  const specials = [
    ['usd', mkOrder(9001, now - 5 * 864e5, 'completed', L(9001), { currency: 'USD' })],
    ['trash', mkOrder(9002, now - 5 * 864e5 + 1e5, 'trash', L(9002))],
    ['noitems', mkOrder(9003, now - 5 * 864e5 + 2e5, 'completed', [])],
    ['baddate', mkOrder(9004, now - 5 * 864e5 + 3e5, 'completed', L(9004), { date_created_gmt: '' })],
    ['fees', mkOrder(9005, now - 4 * 864e5, 'completed', L(9005), { fee_lines: [{ total: '-40.00' }, { total: '10.00' }], payment_method: 'bacs' })],
    ['fullrefund', mkOrder(9006, now - 4 * 864e5 + 1e5, 'completed', L(9006), { total: '180.00', refunds: [{ id: 1, total: '-180.00' }] })],
    ['partialrefund', mkOrder(9007, now - 4 * 864e5 + 2e5, 'completed', L(9007), { total: '180.00', refunds: [{ id: 2, total: '-30.00' }] })],
  ];
  const flags = {}; for (const [k, o] of specials) { orders.push(o); flags[k] = o.id; }
  return { products, variations, orders, flags, expectedImported: orders.length - 4 };
}

export async function startWooMock(store, { validKeys = [['ck_good', 'cs_good']], currency = 'PKR', delayMs = 0 } = {}) {
  const st = { store, valid: new Set(validKeys.map(([k, s]) => `${k}:${s}`)), currency, reject: false, delayMs, requests: 0, byPath: {} };
  const server = http.createServer(async (req, res) => {
    st.requests++;
    if (st.delayMs) await new Promise((r) => setTimeout(r, st.delayMs));
    const u = new URL(req.url, 'http://x'); const q = u.searchParams;
    const path = u.pathname.startsWith('/wp-json/wc/v3/') ? u.pathname.slice('/wp-json/wc/v3/'.length) : null;
    st.byPath[path ?? u.pathname] = (st.byPath[path ?? u.pathname] ?? 0) + 1;
    const send = (code, body, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(body)); };
    if (path === null) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<html>404</html>'); }
    const fromHeader = (req.headers.authorization ?? '').startsWith('Basic ') ? Buffer.from(req.headers.authorization.slice(6), 'base64').toString() : null;
    const creds = fromHeader ?? `${q.get('consumer_key')}:${q.get('consumer_secret')}`;
    if (st.reject || !st.valid.has(creds)) return send(401, { code: 'woocommerce_rest_authentication_error', message: 'Invalid signature' });
    const page = (list) => { const per = Math.min(100, Number(q.get('per_page') ?? 10)), p = Number(q.get('page') ?? 1); return send(200, list.slice((p - 1) * per, p * per), { 'x-wp-total': String(list.length), 'x-wp-totalpages': String(Math.max(1, Math.ceil(list.length / per))) }); };
    if (path === 'settings/general/woocommerce_currency') return send(200, { id: 'woocommerce_currency', value: st.currency });
    const ma = q.get('modified_after'), after = q.get('after');
    const vm = path.match(/^products\/(\d+)\/variations$/);
    if (vm) return page(store.variations[Number(vm[1])] ?? []);
    if (path === 'products') return page(store.products.filter((p) => !ma || p.date_modified_gmt > ma));
    if (path === 'orders') {
      const list = store.orders.filter((o) => (!ma || o.date_modified_gmt > ma) && (!after || !o.date_created_gmt || o.date_created_gmt >= after)).sort((a, b) => (a.date_modified_gmt < b.date_modified_gmt ? -1 : a.date_modified_gmt > b.date_modified_gmt ? 1 : a.id - b.id));
      return page(list);
    }
    return send(404, { code: 'rest_no_route' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { st, url: `http://127.0.0.1:${server.address().port}`, stop: () => server.close() };
}
export const toIso = iso;
