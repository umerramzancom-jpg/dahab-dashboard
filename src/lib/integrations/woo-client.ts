// Minimal, defensive WooCommerce REST (wc/v3) client. All network access goes through the injected `request` function
// (the SSRF-safe one in production), so this file never opens sockets itself.
import type { RequestFn } from './ssrf.ts';

export type WooErrorKind = 'auth' | 'forbidden' | 'not_found' | 'rate_limited' | 'server' | 'network' | 'invalid_response' | 'blocked' | 'too_large';
export class WooError extends Error {
  kind: WooErrorKind;
  status?: number;
  constructor(kind: WooErrorKind, message: string, status?: number) { super(message); this.name = 'WooError'; this.kind = kind; this.status = status; }
  /** Errors that mean "stop and ask the user" rather than "try again later". */
  get needsAttention() { return this.kind === 'auth' || this.kind === 'forbidden' || this.kind === 'not_found' || this.kind === 'blocked'; }
}
export interface WooClientOptions { baseUrl: string; key: string; secret: string; request: RequestFn; timeoutMs?: number; maxBytes?: number; retries?: number; sleep?: (ms: number) => Promise<void>; allowPrivate?: boolean }
export interface Page<T> { data: T[]; total: number | null; totalPages: number | null }
type Params = Record<string, string | number | boolean | undefined>;

const PRODUCT_FIELDS = 'id,name,sku,price,regular_price,sale_price,status,type,categories,images,variations,date_modified_gmt';
const VARIATION_FIELDS = 'id,sku,price,regular_price,status,attributes,image,date_modified_gmt';
export const ORDER_FIELDS = 'id,number,status,currency,date_created_gmt,date_modified_gmt,date_paid_gmt,total,discount_total,shipping_total,payment_method,customer_id,billing,shipping,line_items,fee_lines,refunds';

export function createWooClient(o: WooClientOptions) {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = o.retries ?? 2;
  const basic = 'Basic ' + Buffer.from(`${o.key}:${o.secret}`).toString('base64');
  let authInQuery = false;                    // some hosts strip the Authorization header: fall back to query-string keys (still HTTPS)
  let useRestRoute = false;                   // sites without pretty permalinks serve the API at /?rest_route=/wc/v3/...

  const url = (path: string, params: Params) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
    if (authInQuery) { q.set('consumer_key', o.key); q.set('consumer_secret', o.secret); }
    if (useRestRoute) { q.set('rest_route', `/wc/v3/${path}`); return `${o.baseUrl}/?${q.toString()}`; }
    return `${o.baseUrl}/wp-json/wc/v3/${path}${q.size ? `?${q.toString()}` : ''}`;
  };

  async function once(path: string, params: Params, init?: { body: string }) {
    try {
      return await o.request({ url: url(path, params), ...(init ? { method: 'POST' as const, body: init.body } : {}), headers: authInQuery ? {} : { authorization: basic }, timeoutMs: o.timeoutMs ?? 20_000, maxBytes: o.maxBytes ?? 8_000_000, allowPrivate: o.allowPrivate });
    } catch (e) {
      const name = (e as Error).name;
      if (name === 'BlockedHostError' || name === 'UrlError') throw new WooError('blocked', (e as Error).message);
      if (name === 'ResponseTooLargeError') throw new WooError('too_large', (e as Error).message);
      throw new WooError('network', `Could not reach the store: ${(e as Error).message}`);
    }
  }

  async function call(path: string, params: Params = {}, write?: { body: string }): Promise<{ json: unknown; headers: Record<string, string> }> {
    let attempt = 0;
    for (;;) {
      let res;
      try { res = await once(path, params, write); }
      catch (e) { if (e instanceof WooError && e.kind === 'network' && attempt < retries) { attempt++; await sleep(400 * attempt); continue; } throw e; }
      const { status } = res;
      if (status === 401 && !authInQuery) { authInQuery = true; continue; }                                           // retry once with query-string keys
      if (status === 404 && !useRestRoute && /^\s*</.test(res.body) ) { useRestRoute = true; continue; }              // HTML 404: try the plain-permalink route
      if (write && (status === 401 || status === 403)) throw new WooError('forbidden', 'These API keys cannot change orders. In WooCommerce open Settings, Advanced, REST API and create a key with Read/Write permission, then reconnect the store in Integrations.', status);
      if (status === 401) throw new WooError('auth', 'The store rejected the API keys. Check the consumer key and secret.', 401);
      if (status === 403) throw new WooError('forbidden', 'These API keys do not have permission to read this data. Create a key with Read access.', 403);
      if (status === 404) throw new WooError('not_found', 'The WooCommerce REST API was not found at this URL. Is WooCommerce installed and the REST API enabled?', 404);
      if (status === 429 || status >= 500) {
        if (attempt < retries) { attempt++; const ra = Number(res.headers['retry-after']); await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 5) * 1000 : 600 * attempt); continue; }
        throw new WooError(status === 429 ? 'rate_limited' : 'server', status === 429 ? 'The store is rate limiting requests. Try again later.' : `The store returned an error (${status}).`, status);
      }
      if (status >= 300 && status < 400) throw new WooError('invalid_response', 'The store redirected the request. Use the exact, final store URL (including https and any www).', status);
      if (status < 200 || status >= 300) throw new WooError('invalid_response', `Unexpected response from the store (${status}).`, status);
      try { return { json: JSON.parse(res.body), headers: res.headers }; }
      catch { throw new WooError('invalid_response', 'The store did not return WooCommerce API data. Is the REST API enabled, and is a security plugin blocking it?', status); }
    }
  }

  async function list<T>(path: string, params: Params): Promise<Page<T>> {
    const { json, headers } = await call(path, params);
    if (!Array.isArray(json)) throw new WooError('invalid_response', 'The store returned an unexpected response (expected a list).');
    const n = (v?: string) => { const x = Number(v); return v !== undefined && Number.isFinite(x) ? x : null; };
    return { data: json as T[], total: n(headers['x-wp-total']), totalPages: n(headers['x-wp-totalpages']) };
  }

  return {
    /** Store currency (ISO code) or null when the store does not report one. Used before every sync. */
    async getCurrency(): Promise<string | null> {
      const { json } = await call('settings/general/woocommerce_currency');
      const v = typeof (json as { value?: unknown })?.value === 'string' ? (json as { value: string }).value.toUpperCase() : null;
      return v && /^[A-Z]{3}$/.test(v) ? v : null;
    },
    /** Verifies the keys can read products and orders, and returns the store currency and rough sizes. Never writes anything. */
    async inspect() {
      const prod = await list<unknown>('products', { per_page: 1, _fields: 'id' });
      const ord = await list<unknown>('orders', { per_page: 1, _fields: 'id' });
      const { json } = await call('settings/general/woocommerce_currency');
      const currency = typeof (json as { value?: unknown })?.value === 'string' ? ((json as { value: string }).value || '').toUpperCase() : null;
      if (currency && !/^[A-Z]{3}$/.test(currency)) throw new WooError('invalid_response', 'The store reported an invalid currency.');
      return { currency, productCount: prod.total, orderCount: ord.total };
    },
    listProducts: (p: { page: number; perPage?: number; modifiedAfter?: string }) =>
      list<unknown>('products', { per_page: p.perPage ?? 100, page: p.page, orderby: 'id', order: 'asc', status: 'any', modified_after: p.modifiedAfter, dates_are_gmt: p.modifiedAfter ? true : undefined, _fields: PRODUCT_FIELDS }),
    listVariations: (productId: number, p: { page: number; perPage?: number }) =>
      list<unknown>(`products/${Math.trunc(productId)}/variations`, { per_page: p.perPage ?? 100, page: p.page, _fields: VARIATION_FIELDS }),
    /** Changes an order's status (and adds a private note). Needs a Read/Write API key. POST to the order is WooCommerce's update call. */
    async updateOrderStatus(orderId: number, status: string, note?: string): Promise<{ status: string }> {
      if (!Number.isInteger(orderId) || orderId <= 0) throw new WooError('invalid_response', 'Invalid order id');
      const { json } = await call(`orders/${orderId}`, {}, { body: JSON.stringify({ status }) });
      const got = String((json as { status?: unknown })?.status ?? '');
      if (!got) throw new WooError('invalid_response', 'The store did not confirm the change.');
      if (note) { try { await call(`orders/${orderId}/notes`, {}, { body: JSON.stringify({ note: note.slice(0, 500), customer_note: false }) }); } catch { /* the note is a courtesy: the status change already worked */ } }
      return { status: got };
    },
    /** Saves an order with no changes. Used to check that the keys may edit orders (a read-only key is refused here). */
    async touchOrder(orderId: number): Promise<void> {
      if (!Number.isInteger(orderId) || orderId <= 0) throw new WooError('invalid_response', 'Invalid order id');
      await call(`orders/${orderId}`, { _fields: 'id' }, { body: '{}' });
    },
    listOrders: (p: { page: number; perPage?: number; modifiedAfter?: string; createdAfter?: string }) =>
      list<unknown>('orders', { per_page: p.perPage ?? 100, page: p.page, orderby: 'modified', order: 'asc', status: 'any', modified_after: p.modifiedAfter, after: p.createdAfter, dates_are_gmt: p.modifiedAfter || p.createdAfter ? true : undefined, _fields: ORDER_FIELDS }),
  };
}
export type WooClient = ReturnType<typeof createWooClient>;
