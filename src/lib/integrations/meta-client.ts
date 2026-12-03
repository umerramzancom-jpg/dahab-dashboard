// Minimal, defensive Meta Graph / Marketing API client. All network access goes through the injected `request` function (the SSRF-safe one
// in production). The access token travels in the Authorization header, never in a URL, and every call carries appsecret_proof so a leaked
// token is useless without the app secret. Read-only: this client has no call that creates, changes or deletes anything at Meta.
import { createHmac } from 'node:crypto';
import type { RequestFn } from './ssrf.ts';

export type MetaErrorKind = 'auth' | 'permission' | 'rate_limited' | 'server' | 'network' | 'invalid_request' | 'invalid_response' | 'too_large' | 'blocked';
export class MetaError extends Error {
  kind: MetaErrorKind; status?: number; code?: number;
  constructor(kind: MetaErrorKind, message: string, status?: number, code?: number) { super(message); this.name = 'MetaError'; this.kind = kind; this.status = status; this.code = code; }
  /** Errors that mean "ask the user to reconnect or fix access" rather than "try again later". */
  get needsAttention() { return this.kind === 'auth' || this.kind === 'permission' || this.kind === 'blocked'; }
}
export interface MetaClientOptions { appId: string; appSecret: string; version: string; request: RequestFn; baseUrl?: string; timeoutMs?: number; maxBytes?: number; retries?: number; sleep?: (ms: number) => Promise<void>; allowPrivate?: boolean }
export interface MetaAdAccount { id: string; name: string; currency: string | null; status: number | null; timezone: string | null }
export interface Paged<T> { data: T[]; next: string | null }
type Params = Record<string, string | number | undefined>;

export const META_SCOPES = ['ads_read'];                                  // read-only access to ad accounts and their insights
export const GRAPH_VERSION_RE = /^v\d{2}\.\d$/;

const AUTH_CODES = new Set([102, 190, 463, 467]);                          // invalid / expired / revoked token or session
const PERMISSION_CODES = new Set([3, 10, 200, 278, 294, 2500]);
const RATE_CODES = new Set([4, 17, 32, 341, 613]);
const rateCode = (c: number) => RATE_CODES.has(c) || (c >= 80000 && c <= 80014);

export function createMetaClient(o: MetaClientOptions) {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = o.retries ?? 2;
  const base = (o.baseUrl ?? 'https://graph.facebook.com').replace(/\/+$/, '');
  if (!GRAPH_VERSION_RE.test(o.version)) throw new Error(`Invalid Graph API version "${o.version}" (expected something like v23.0)`);
  const proof = (token: string) => createHmac('sha256', o.appSecret).update(token).digest('hex');
  const qs = (p: Params) => { const q = new URLSearchParams(); for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== '') q.set(k, String(v)); return q.toString(); };

  async function once(url: string, token?: string) {
    try {
      return await o.request({ url, headers: token ? { authorization: `Bearer ${token}`, accept: 'application/json' } : { accept: 'application/json' }, timeoutMs: o.timeoutMs ?? 25_000, maxBytes: o.maxBytes ?? 8_000_000, allowPrivate: o.allowPrivate });
    } catch (e) {
      const name = (e as Error).name;
      if (name === 'BlockedHostError' || name === 'UrlError') throw new MetaError('blocked', (e as Error).message);
      if (name === 'ResponseTooLargeError') throw new MetaError('too_large', (e as Error).message);
      throw new MetaError('network', `Could not reach Meta: ${(e as Error).message}`);
    }
  }
  const classify = (status: number, body: string): MetaError => {
    let err: { message?: unknown; code?: unknown; error_subcode?: unknown } = {};
    try { err = (JSON.parse(body) as { error?: typeof err }).error ?? {}; } catch { /* not JSON */ }
    const code = typeof err.code === 'number' ? err.code : undefined;
    const msg = typeof err.message === 'string' ? err.message.replace(/\s+/g, ' ').slice(0, 220) : '';
    if (code !== undefined && AUTH_CODES.has(code)) return new MetaError('auth', 'Meta rejected the saved sign-in (it expired, was revoked, or the password changed). Reconnect Meta Ads.', status, code);
    if (code !== undefined && (PERMISSION_CODES.has(code) || (code >= 200 && code <= 299))) return new MetaError('permission', `Meta says this sign-in cannot read that data${msg ? ` (${msg})` : ''}. Reconnect and approve ad account access.`, status, code);
    if (code !== undefined && rateCode(code)) return new MetaError('rate_limited', 'Meta is rate limiting requests. The sync will continue later.', status, code);
    if (code === 1 || code === 2 || status >= 500) return new MetaError('server', `Meta returned a temporary error (${status}).`, status, code);
    if (status === 401) return new MetaError('auth', 'Meta rejected the saved sign-in. Reconnect Meta Ads.', status, code);
    if (status === 403) return new MetaError('permission', 'Meta denied access to this data. Reconnect and approve ad account access.', status, code);
    if (status === 429) return new MetaError('rate_limited', 'Meta is rate limiting requests. The sync will continue later.', status, code);
    return new MetaError('invalid_request', `Meta rejected the request${msg ? `: ${msg}` : ` (${status})`}.`, status, code);
  };

  async function call(path: string, params: Params, token?: string): Promise<unknown> {
    const q = qs({ ...params, ...(token ? { appsecret_proof: proof(token) } : {}) });
    const url = `${base}/${o.version}/${path}${q ? `?${q}` : ''}`;
    for (let attempt = 0; ; attempt++) {
      let res;
      try { res = await once(url, token); }
      catch (e) { if (e instanceof MetaError && e.kind === 'network' && attempt < retries) { await sleep(500 * (attempt + 1)); continue; } throw e; }
      if (res.status >= 200 && res.status < 300) {
        try { return JSON.parse(res.body); } catch { throw new MetaError('invalid_response', 'Meta returned a response that could not be read.', res.status); }
      }
      const err = classify(res.status, res.body);
      if ((err.kind === 'server' || err.kind === 'rate_limited') && attempt < retries) { await sleep(err.kind === 'rate_limited' ? 1500 * (attempt + 1) : 600 * (attempt + 1)); continue; }
      throw err;
    }
  }
  const asPage = <T>(json: unknown, map: (x: unknown) => T | null): Paged<T> => {
    const j = json as { data?: unknown; paging?: { cursors?: { after?: unknown }; next?: unknown } } | null;
    if (!j || !Array.isArray(j.data)) throw new MetaError('invalid_response', 'Meta returned an unexpected response (expected a list).');
    const data: T[] = []; for (const x of j.data) { const m = map(x); if (m !== null) data.push(m); }
    const after = j.paging?.next && typeof j.paging.cursors?.after === 'string' ? j.paging.cursors.after : null;
    return { data, next: after };
  };
  const toAccount = (x: unknown): MetaAdAccount | null => {
    const a = x as Record<string, unknown> | null;
    const id = a && (typeof a.account_id === 'string' || typeof a.account_id === 'number') ? String(a.account_id) : '';
    if (!/^\d{5,20}$/.test(id)) return null;
    const cur = typeof a?.currency === 'string' ? a.currency.toUpperCase() : null;
    return { id: `act_${id}`, name: typeof a?.name === 'string' && a.name ? a.name.slice(0, 200) : `Ad account ${id}`, currency: cur && /^[A-Z]{3}$/.test(cur) ? cur : null,
      status: typeof a?.account_status === 'number' ? a.account_status : null, timezone: typeof a?.timezone_name === 'string' ? a.timezone_name : null };
  };
  const ACCOUNT_FIELDS = 'account_id,name,currency,account_status,timezone_name';

  return {
    /** Where to send the user to approve access. */
    authorizationUrl: (i: { redirectUri: string; state: string }) =>
      `https://www.facebook.com/${o.version}/dialog/oauth?${qs({ client_id: o.appId, redirect_uri: i.redirectUri, state: i.state, scope: META_SCOPES.join(','), response_type: 'code' })}`,

    async exchangeCode(code: string, redirectUri: string): Promise<{ accessToken: string }> {
      const j = await call('oauth/access_token', { client_id: o.appId, client_secret: o.appSecret, redirect_uri: redirectUri, code }) as { access_token?: unknown };
      if (typeof j?.access_token !== 'string' || !j.access_token) throw new MetaError('invalid_response', 'Meta did not return an access token.');
      return { accessToken: j.access_token };
    },
    /** Swaps the short-lived token for a long-lived one (about 60 days). */
    async extendToken(token: string): Promise<{ accessToken: string; expiresAt: string | null }> {
      const j = await call('oauth/access_token', { grant_type: 'fb_exchange_token', client_id: o.appId, client_secret: o.appSecret, fb_exchange_token: token }) as { access_token?: unknown; expires_in?: unknown };
      if (typeof j?.access_token !== 'string' || !j.access_token) throw new MetaError('invalid_response', 'Meta did not return a long-lived token.');
      const secs = Number(j.expires_in);
      return { accessToken: j.access_token, expiresAt: Number.isFinite(secs) && secs > 0 ? new Date(Date.now() + secs * 1000).toISOString() : null };
    },
    async me(token: string): Promise<{ id: string; name: string }> {
      const j = await call('me', { fields: 'id,name' }, token) as { id?: unknown; name?: unknown };
      if (typeof j?.id !== 'string') throw new MetaError('invalid_response', 'Meta did not return the signed-in account.');
      return { id: j.id, name: typeof j.name === 'string' ? j.name.slice(0, 120) : '' };
    },
    /** Every ad account this sign-in can read (follows pages, capped at 500). */
    async adAccounts(token: string): Promise<MetaAdAccount[]> {
      const out: MetaAdAccount[] = []; let after: string | undefined;
      for (let i = 0; i < 5; i++) {
        const p = asPage(await call('me/adaccounts', { fields: ACCOUNT_FIELDS, limit: 100, after }, token), toAccount);
        out.push(...p.data);
        if (!p.next) break; after = p.next;
      }
      return out;
    },
    async account(token: string, accountId: string): Promise<MetaAdAccount> {
      if (!/^act_\d{5,20}$/.test(accountId)) throw new MetaError('invalid_request', 'Invalid ad account id.');
      const a = toAccount(await call(accountId, { fields: ACCOUNT_FIELDS }, token));
      if (!a) throw new MetaError('invalid_response', 'Meta did not return the ad account.');
      return a;
    },
    async listCampaigns(token: string, accountId: string, p: { after?: string | null } = {}): Promise<Paged<unknown>> {
      return asPage(await call(`${accountId}/campaigns`, { fields: 'id,name,objective,status,effective_status,start_time,daily_budget,lifetime_budget', limit: 200, after: p.after ?? undefined }, token), (x) => x);
    },
    /** Daily rows per campaign. Dates are in the ad account's time zone. Meta only returns days that had delivery. */
    async insights(token: string, accountId: string, p: { since: string; until: string; after?: string | null }): Promise<Paged<unknown>> {
      return asPage(await call(`${accountId}/insights`, {
        level: 'campaign', time_increment: 1, time_range: JSON.stringify({ since: p.since, until: p.until }), limit: 500, after: p.after ?? undefined,
        fields: 'campaign_id,campaign_name,spend,impressions,reach,inline_link_clicks,actions,action_values,date_start',
      }, token), (x) => x);
    },
  };
}
export type MetaClient = ReturnType<typeof createMetaClient>;
