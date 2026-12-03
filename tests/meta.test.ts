// Meta Ads: pure mapping, the Graph client (against a fake transport), OAuth state, the sync engine and the service flow (against an in-memory
// database stand-in). The SQL half lives in tests/meta.test.sql. Nothing here talks to Meta or to a real database.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { addDays, convertInsight, dateInZone, mapCampaign, mapInsight, pickAction, windowFor } from '../src/lib/integrations/meta-map.ts';
import { MetaError, createMetaClient } from '../src/lib/integrations/meta-client.ts';
import { newNonce, nonceMatches, signState, verifyState } from '../src/lib/integrations/meta-oauth.ts';
import { DEFAULT_META_CONFIG, metaSettingsSchema, resolveMetaConfig } from '../src/lib/integrations/meta-config.ts';
import { runMetaSync } from '../src/lib/integrations/meta-sync.ts';
import { createIntegrationService, ServiceError } from '../src/lib/integrations/service.ts';
import { decryptJson, aadFor } from '../src/lib/integrations/crypto.ts';
import { tokenState } from '../src/lib/integrations/view.ts';
import type { RequestFn, RequestOptions } from '../src/lib/integrations/ssrf.ts';

const rejects = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as Error & { code?: string; kind?: string }; } assert.fail('expected a rejection'); };

// ================= mapping =================
{
  const acts = (o: Record<string, number>) => Object.entries(o).map(([action_type, value]) => ({ action_type, value: String(value) }));
  // one sale reported under three names must be counted ONCE
  assert.equal(pickAction(acts({ omni_purchase: 5, purchase: 5, 'offsite_conversion.fb_pixel_purchase': 5 }), ['omni_purchase', 'purchase']), 5);
  assert.equal(pickAction(acts({ purchase: 4, 'offsite_conversion.fb_pixel_purchase': 4 }), ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase']), 4);
  assert.equal(pickAction(acts({ link_click: 9 }), ['purchase']), 0);
  assert.equal(pickAction(undefined, ['purchase']), 0);
  assert.equal(pickAction([{ action_type: 'purchase', value: 'abc' }], ['purchase']), 0);
  assert.equal(pickAction([{ action_type: 'purchase', value: '-3' }], ['purchase']), 0);

  const m = mapInsight({ campaign_id: '120200000001', campaign_name: 'Rings | broad', date_start: '2026-11-02', spend: '250.505', impressions: '10000', reach: '8000', inline_link_clicks: '200',
    actions: acts({ landing_page_view: 150, omni_add_to_cart: 20, add_to_cart: 20, omni_initiated_checkout: 10, omni_purchase: 4, purchase: 4 }),
    action_values: acts({ omni_purchase: 6000, purchase: 6000 }) })!;
  assert.deepEqual({ ...m }, { campaign_external_id: '120200000001', campaign_name: 'Rings | broad', date: '2026-11-02', spend: 250.51, impressions: 10000, reach: 8000, link_clicks: 200,
    landing_page_views: 150, add_to_carts: 20, initiate_checkouts: 10, purchases: 4, attributed_value: 6000 });
  // a day with delivery but no conversions: zeros, not invented values
  const z = mapInsight({ campaign_id: '1', date_start: '2026-11-03', spend: '10', impressions: '100' })!;
  assert.equal(z.purchases, 0); assert.equal(z.attributed_value, 0); assert.equal(z.link_clicks, 0);
  for (const bad of [null, 'x', {}, { campaign_id: 'abc', date_start: '2026-11-03' }, { campaign_id: '1' }, { campaign_id: '1', date_start: '03/11/2026' }, { campaign_id: '1; drop table', date_start: '2026-11-03' }]) assert.equal(mapInsight(bad), null);
  assert.equal(mapInsight({ campaign_id: '1', date_start: '2026-11-03', spend: '-5' })!.spend, 0, 'negative spend is clamped');

  assert.deepEqual(mapCampaign({ id: '77', name: ' Sets ', objective: 'OUTCOME_SALES', effective_status: 'ACTIVE', start_time: '2026-10-01T00:00:00+0500', daily_budget: '150000' }),
    { external_id: '77', name: 'Sets', objective: 'OUTCOME_SALES', status: 'active', budget_type: 'CBO', daily_budget: null, start_date: '2026-10-01' });
  assert.equal(mapCampaign({ id: '78', effective_status: 'CAMPAIGN_PAUSED' })!.status, 'paused');
  assert.equal(mapCampaign({ id: '79', effective_status: 'ARCHIVED' })!.status, 'completed');
  assert.equal(mapCampaign({ id: '80', status: 'ACTIVE' })!.budget_type, 'ABO');
  assert.equal(mapCampaign({ id: '81', effective_status: 'SOMETHING_NEW' })!.status, 'paused', 'unknown statuses never count as active');
  assert.equal(mapCampaign({ id: '82' })!.name, 'Meta campaign 82');
  assert.equal(mapCampaign({ id: 'x' }), null); assert.equal(mapCampaign(null), null);

  assert.equal(addDays('2026-03-01', -1), '2026-02-28'); assert.equal(addDays('2026-12-31', 1), '2027-01-01'); assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.deepEqual(windowFor('2026-12-03', 28), { since: '2026-11-06', until: '2026-12-03' });
  assert.deepEqual(windowFor('2026-12-03', 1), { since: '2026-12-03', until: '2026-12-03' });
  // 23:30 UTC on 3 Dec is already 4 Dec in Karachi (UTC+5)
  assert.equal(dateInZone(new Date('2026-12-03T23:30:00Z'), 'Asia/Karachi'), '2026-12-04');
  assert.equal(dateInZone(new Date('2026-12-03T23:30:00Z'), 'America/Los_Angeles'), '2026-12-03');
  assert.equal(dateInZone(new Date('2026-12-03T10:00:00Z'), 'Not/AZone'), '2026-12-03');
  assert.equal(tokenState(null).state, 'unknown');
  assert.equal(tokenState('2026-12-01T00:00:00Z', Date.parse('2026-12-03T00:00:00Z')).state, 'expired');
  assert.equal(tokenState('2026-12-06T00:00:00Z', Date.parse('2026-12-03T00:00:00Z')).state, 'soon');
  assert.equal(tokenState('2027-01-20T00:00:00Z', Date.parse('2026-12-03T00:00:00Z')).state, 'ok');
  const base = mapInsight({ campaign_id: '1', date_start: '2026-11-03', spend: '10.10', impressions: '100', inline_link_clicks: '7', actions: [{ action_type: 'purchase', value: '2' }], action_values: [{ action_type: 'purchase', value: '33.33' }] })!;
  assert.equal(convertInsight(base, 1), base);
  const cv = convertInsight(base, 283.5); assert.equal(cv.spend, 2863.35); assert.equal(cv.attributed_value, 9449.06);
  assert.deepEqual([cv.purchases, cv.impressions, cv.link_clicks], [2, 100, 7], 'only money is converted, never counts');
  assert.ok(metaSettingsSchema.safeParse({ fx_rate: 285 }).success && metaSettingsSchema.safeParse({ fx_rate: null }).success);
  assert.ok(!metaSettingsSchema.safeParse({ fx_rate: 0 }).success && !metaSettingsSchema.safeParse({ fx_rate: -3 }).success && !metaSettingsSchema.safeParse({ fx_rate: 1e9 }).success && !metaSettingsSchema.safeParse({ fx_rate: 'x' }).success);
  assert.equal(DEFAULT_META_CONFIG.days_back, 90);
  assert.equal(resolveMetaConfig({ days_back: 9999 }).days_back, 90, 'invalid stored settings fall back to defaults');
  assert.ok(!metaSettingsSchema.safeParse({ days_back: 3 }).success && !metaSettingsSchema.safeParse({ sync_interval_hours: 0 }).success);
  assert.ok(metaSettingsSchema.safeParse({ days_back: 30, sync_interval_hours: 12 }).success);
}

// ================= oauth state =================
{
  const key = randomBytes(32), now = 1_800_000_000_000;
  const n = newNonce(); assert.ok(n.length >= 20 && n !== newNonce());
  const st = { u: 'user-1', p: 'proj-1', i: null, n, e: now + 600_000 };
  const tok = signState(st, key);
  assert.deepEqual(verifyState(tok, key, now), st);
  assert.equal(verifyState(tok, key, now + 600_001), null, 'expired state accepted');
  assert.equal(verifyState(tok, randomBytes(32), now), null, 'state verified under another key');
  const [b, s] = tok.split('.');
  const forged = Buffer.from(JSON.stringify({ ...st, u: 'attacker' })).toString('base64url');
  assert.equal(verifyState(`${forged}.${s}`, key, now), null, 'forged payload accepted');
  for (const bad of ['', 'x', `${b}`, `${b}.`, `${b}.${s}.extra`, `.${s}`, 'a'.repeat(2000)]) assert.equal(verifyState(bad, key, now), null);
  assert.ok(nonceMatches(n, n) && !nonceMatches(undefined, n) && !nonceMatches('x', n) && !nonceMatches(n.slice(0, -1) + (n.endsWith('A') ? 'B' : 'A'), n));
  assert.equal(verifyState(signState({ ...st, i: 'int-9' }, key), key, now)!.i, 'int-9');
}

// ================= graph client against a fake transport =================
interface Seen { url: URL; headers: Record<string, string> }
const graph = (handler: (u: URL, n: number) => { status?: number; body: unknown }): { request: RequestFn; seen: Seen[] } => {
  const seen: Seen[] = []; let n = 0;
  const request: RequestFn = async (o: RequestOptions) => {
    const url = new URL(o.url); seen.push({ url, headers: o.headers ?? {} });
    const r = handler(url, n++);
    return { status: r.status ?? 200, headers: {}, body: typeof r.body === 'string' ? r.body : JSON.stringify(r.body) };
  };
  return { request, seen };
};
const noSleep = async () => {};
const APP = { appId: '1234567890', appSecret: 'app-secret-value-123456', version: 'v23.0' };
{
  const g = graph((u) => {
    if (u.pathname.endsWith('/oauth/access_token')) return { body: u.searchParams.get('grant_type') === 'fb_exchange_token' ? { access_token: 'LONG', expires_in: 5184000 } : { access_token: 'SHORT' } };
    if (u.pathname.endsWith('/me')) return { body: { id: '555', name: 'Umer' } };
    if (u.pathname.endsWith('/me/adaccounts')) return u.searchParams.get('after') ? { body: { data: [{ account_id: '222222', name: 'Second', currency: 'USD', account_status: 101 }], paging: { cursors: { after: 'c2' } } } }
      : { body: { data: [{ account_id: '111111', name: 'Dahab PK', currency: 'pkr', account_status: 1, timezone_name: 'Asia/Karachi' }, { account_id: 'bad' }], paging: { cursors: { after: 'c1' }, next: 'https://x' } } };
    return { status: 404, body: {} };
  });
  const c = createMetaClient({ ...APP, request: g.request, sleep: noSleep });
  const url = c.authorizationUrl({ redirectUri: 'https://app.example/api/integrations/meta/callback', state: 'STATE' });
  assert.ok(url.startsWith('https://www.facebook.com/v23.0/dialog/oauth?')); const au = new URL(url);
  assert.equal(au.searchParams.get('scope'), 'ads_read', 'only the read-only ads permission may be requested'); assert.equal(au.searchParams.get('state'), 'STATE'); assert.equal(au.searchParams.get('client_id'), APP.appId);
  assert.ok(!url.includes(APP.appSecret), 'app secret in the browser redirect');
  assert.deepEqual(await c.exchangeCode('CODE', 'https://app.example/cb'), { accessToken: 'SHORT' });
  const l = await c.extendToken('SHORT'); assert.equal(l.accessToken, 'LONG'); assert.ok(l.expiresAt && Date.parse(l.expiresAt) > Date.now() + 50 * 86_400_000);
  assert.deepEqual(await c.me('LONG'), { id: '555', name: 'Umer' });
  const accts = await c.adAccounts('LONG');
  assert.deepEqual(accts.map((a) => [a.id, a.currency, a.status]), [['act_111111', 'PKR', 1], ['act_222222', 'USD', 101]], 'follows pages, normalises ids and currency, drops junk');
  // the token is in the Authorization header, never in a URL; every authenticated call carries a correct appsecret_proof
  for (const s of g.seen.filter((x) => x.url.pathname.endsWith('/me') || x.url.pathname.endsWith('/adaccounts'))) {
    assert.equal(s.headers.authorization, 'Bearer LONG'); assert.ok(!s.url.href.includes('LONG'), 'token in URL');
    assert.equal(s.url.searchParams.get('appsecret_proof'), createHmac('sha256', APP.appSecret).update('LONG').digest('hex'));
  }
  assert.throws(() => createMetaClient({ ...APP, version: '23', request: g.request }), /Invalid Graph API version/);
  await rejects(c.account('LONG', 'act_1; drop')); await rejects(c.account('LONG', '123'));
}
{
  const err = (status: number, code: number, message = 'm') => ({ status, body: { error: { message, code, type: 'OAuthException' } } });
  const run = async (resp: { status: number; body: unknown }, retries = 0) => { const g = graph(() => resp); return rejects(createMetaClient({ ...APP, request: g.request, sleep: noSleep, retries }).me('T')) as Promise<MetaError>; };
  const kind = async (status: number, code: number) => (await run(err(status, code))).kind;
  assert.equal(await kind(400, 190), 'auth'); assert.equal(await kind(401, 102), 'auth'); assert.equal(await kind(400, 463), 'auth');
  assert.equal(await kind(403, 200), 'permission'); assert.equal(await kind(400, 10), 'permission'); assert.equal(await kind(400, 294), 'permission');
  assert.equal(await kind(400, 17), 'rate_limited'); assert.equal(await kind(400, 4), 'rate_limited'); assert.equal(await kind(400, 80004), 'rate_limited'); assert.equal(await kind(429, 0), 'rate_limited');
  assert.equal(await kind(500, 2), 'server'); assert.equal(await kind(503, 0), 'server');
  assert.equal(await kind(400, 100), 'invalid_request');
  assert.ok((await run(err(400, 190))).needsAttention && (await run(err(403, 200))).needsAttention && !(await run(err(400, 17))).needsAttention);
  const e = await run(err(400, 190, 'Error validating access token: token=EAAB123SECRET'));
  assert.ok(!e.message.includes('EAAB123SECRET'), 'Meta error text containing a token must not be relayed for auth errors');
  assert.equal((await run({ status: 200, body: 'not json' })).kind, 'invalid_response');
  // transient failures are retried, then succeed
  let calls = 0; const flaky = graph(() => (++calls < 3 ? err(500, 2) : { body: { id: '9', name: 'ok' } }));
  assert.equal((await createMetaClient({ ...APP, request: flaky.request, sleep: noSleep, retries: 2 }).me('T')).id, '9'); assert.equal(calls, 3);
  // auth errors are never retried
  let n2 = 0; const dead = graph(() => { n2++; return err(400, 190); }); await rejects(createMetaClient({ ...APP, request: dead.request, sleep: noSleep, retries: 3 }).me('T')); assert.equal(n2, 1);
  // network failures are retried, a blocked host is not
  let n3 = 0; const down: RequestFn = async () => { n3++; throw new Error('ECONNRESET'); };
  assert.equal(((await rejects(createMetaClient({ ...APP, request: down, sleep: noSleep, retries: 2 }).me('T'))) as MetaError).kind, 'network'); assert.equal(n3, 3);
  const blocked: RequestFn = async () => { const x = new Error('private'); x.name = 'BlockedHostError'; throw x; };
  assert.equal(((await rejects(createMetaClient({ ...APP, request: blocked, sleep: noSleep }).me('T'))) as MetaError).kind, 'blocked');
  // insights request shape
  const g2 = graph(() => ({ body: { data: [{ campaign_id: '1', date_start: '2026-11-02' }], paging: { cursors: { after: 'NEXT' }, next: 'https://x' } } }));
  const page = await createMetaClient({ ...APP, request: g2.request }).insights('T', 'act_111111', { since: '2026-11-01', until: '2026-11-30' });
  const q = g2.seen[0].url; assert.equal(q.pathname, '/v23.0/act_111111/insights'); assert.equal(q.searchParams.get('level'), 'campaign'); assert.equal(q.searchParams.get('time_increment'), '1');
  assert.deepEqual(JSON.parse(q.searchParams.get('time_range')!), { since: '2026-11-01', until: '2026-11-30' }); assert.equal(page.next, 'NEXT');
  assert.equal((await createMetaClient({ ...APP, request: graph(() => ({ body: { data: [] } })).request }).insights('T', 'act_111111', { since: 'a', until: 'b' })).next, null);
}

// ================= in-memory stand-in for the database =================
type Row = Record<string, unknown>;
function fakeDb() {
  const t: Record<string, Row[]> = { integrations: [], projects: [], integration_secrets: [], meta_oauth_sessions: [], sync_runs: [] };
  const rpcLog: { name: string; args: Record<string, unknown> }[] = [];
  const locks = new Set<string>(); let rpcImpl: (name: string, args: Record<string, unknown>) => { data: unknown; error: null | { message: string } } = () => ({ data: true, error: null });
  let ids = 0;
  const builder = (table: string) => {
    const filters: ((r: Row) => boolean)[] = []; let op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select'; let payload: Row | Row[] = {}; let wantRow = false;
    const exec = () => {
      const rows = (t[table] ??= []);
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === 'select') return { data: hit, error: null, count: (t[table] ?? []).length };
      if (op === 'insert') { const items = (Array.isArray(payload) ? payload : [payload]).map((p) => ({ id: p.id ?? `id-${++ids}`, ...p })); rows.push(...items); return { data: items, error: null }; }
      if (op === 'upsert') { const p = payload as Row; const k = Object.keys(p)[0]; const i = rows.findIndex((r) => r[k] === p[k]); if (i >= 0) rows[i] = { ...rows[i], ...p }; else rows.push(p); return { data: [p], error: null }; }
      if (op === 'update') { for (const r of hit) Object.assign(r, payload); return { data: hit, error: null }; }
      t[table] = rows.filter((r) => !hit.includes(r)); return { data: hit, error: null };
    };
    const api: Record<string, unknown> = {
      select: () => { if (op === 'select') op = 'select'; wantRow = true; return api; },
      insert: (p: Row | Row[]) => { op = 'insert'; payload = p; return api; }, update: (p: Row) => { op = 'update'; payload = p; return api; },
      upsert: (p: Row) => { op = 'upsert'; payload = p; return api; }, delete: () => { op = 'delete'; return api; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return api; }, lt: (c: string, v: unknown) => { filters.push((r) => String(r[c]) < String(v)); return api; },
      maybeSingle: async () => { const r = exec(); return { data: (r.data as Row[])[0] ?? null, error: null }; },
      single: async () => { const r = exec(); const d = (r.data as Row[])[0]; return d ? { data: d, error: null } : { data: null, error: { message: 'no row' } }; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(exec()).then(res, rej),
    };
    void wantRow; return api;
  };
  const admin = {
    from: (table: string) => builder(table),
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcLog.push({ name, args });
      if (name === 'try_lock_integration') { const id = args.p_id as string; if (locks.has(id)) return { data: false, error: null }; locks.add(id); return { data: true, error: null }; }
      return rpcImpl(name, args);
    },
  };
  return { admin: admin as never, t, rpcLog, locks, setRpc: (f: typeof rpcImpl) => { rpcImpl = f; } };
}
const key = randomBytes(32);
const USER = 'user-1', PROJECT = 'proj-1';
const projectRow = (currency = 'PKR') => ({ id: PROJECT, user_id: USER, currency, timezone: 'Asia/Karachi' });

// ================= sync engine =================
const insightRows = (campaign: string, from: string, days: number) => Array.from({ length: days }, (_, i) => ({ campaign_id: campaign, campaign_name: `C${campaign}`, date_start: addDays(from, i), spend: '10', impressions: '100', reach: '90', inline_link_clicks: '5' }));
function scenario(over: { currency?: string; pages?: unknown[][]; campaignPages?: unknown[][]; expiresAt?: string | null; accountError?: MetaError; status?: string; syncState?: unknown; config?: unknown } = {}) {
  const db = fakeDb();
  db.t.projects.push(projectRow());
  db.t.integrations.push({ id: 'int-1', user_id: USER, project_id: PROJECT, provider: 'meta_ads', display_name: 'Meta', external_account_id: 'act_111111', status: over.status ?? 'connected', config: over.config ?? {}, sync_state: over.syncState ?? {}, last_sync_at: null });
  const calls: string[] = []; const upserts: { campaigns: unknown[]; insights: unknown[] }[] = [];
  const cp = over.campaignPages ?? [[{ id: '1', name: 'A', effective_status: 'ACTIVE' }]]; const ip = over.pages ?? [insightRows('1', '2026-10-01', 3)];
  const client = {
    account: async () => { calls.push('account'); if (over.accountError) throw over.accountError; return { id: 'act_111111', name: 'Dahab', currency: over.currency ?? 'PKR', status: 1, timezone: 'Asia/Karachi' }; },
    listCampaigns: async (_t: string, _a: string, p: { after?: string | null }) => { const i = p.after ? Number(p.after) : 0; calls.push(`campaigns:${i}`); return { data: cp[i], next: i + 1 < cp.length ? String(i + 1) : null }; },
    insights: async (_t: string, _a: string, p: { since: string; until: string; after?: string | null }) => { const i = p.after ? Number(p.after) : 0; calls.push(`insights:${i}:${p.since}..${p.until}`); return { data: ip[i], next: i + 1 < ip.length ? String(i + 1) : null }; },
  };
  db.setRpc((name, args) => { if (name === 'sync_upsert_meta') { upserts.push({ campaigns: args.p_campaigns as unknown[], insights: args.p_insights as unknown[] });
    return { data: { campaigns_inserted: (args.p_campaigns as unknown[]).length, campaigns_updated: 0, metrics_inserted: (args.p_insights as unknown[]).length, metrics_updated: 0, metrics_skipped_manual: 0, failed: [] }, error: null }; } return { data: true, error: null }; });
  let clock = Date.parse('2026-12-03T10:00:00Z');
  const deps = { admin: db.admin, now: () => new Date(clock), getClient: async () => ({ client: client as never, token: 'TOKEN', expiresAt: over.expiresAt === undefined ? '2027-01-30T00:00:00Z' : over.expiresAt }) };
  return { db, calls, upserts, deps, tick: (ms: number) => { clock += ms; }, integ: () => db.t.integrations[0] };
}
const OPTS = { mode: 'incremental' as const, trigger: 'manual' as const, budgetMs: 40_000 };
{
  // first sync: reads days_back (90), campaigns then insights, tags nothing as manual, records history
  const s = scenario({ pages: [insightRows('1', '2026-10-01', 3)] });
  const r = await runMetaSync(s.deps, 'int-1', OPTS);
  assert.equal(r.status, 'success'); assert.ok(r.done); assert.equal(r.stats.metrics.inserted, 3); assert.equal(r.stats.campaigns.inserted, 1);
  assert.deepEqual(r.stats.window, { since: '2026-09-05', until: '2026-12-03' }, 'first sync reads 90 days ending today in the ad account time zone');
  assert.equal(s.integ().status, 'connected'); assert.equal(s.integ().last_sync_status, 'success'); assert.equal((s.integ().sync_state as { history_loaded: boolean }).history_loaded, true);
  assert.equal((s.integ().config as { currency: string }).currency, 'PKR'); assert.equal((s.integ().config as { ad_account_name: string }).ad_account_name, 'Dahab');
  assert.equal(s.integ().sync_lock_until, null, 'lock released'); assert.equal(s.db.t.sync_runs.length, 1); assert.equal(s.db.t.sync_runs[0].status, 'success');
  assert.deepEqual(s.calls.slice(0, 3), ['account', 'campaigns:0', 'insights:0:2026-09-05..2026-12-03']);
  const row = s.upserts.flatMap((u) => u.insights)[0] as { campaign_external_id: string; spend: number }; assert.equal(row.campaign_external_id, '1'); assert.equal(row.spend, 10);
  // second sync only refreshes the last 28 days (Meta restates recent days)
  s.tick(3_600_000); s.calls.length = 0; s.integ().sync_lock_until = null; s.db.locks.clear();
  const r2 = await runMetaSync(s.deps, 'int-1', OPTS);
  assert.deepEqual(r2.stats.window, { since: '2026-11-06', until: '2026-12-03' }); assert.ok(s.calls.some((c) => c.includes('2026-11-06..2026-12-03')));
  // full resync goes back to days_back again
  s.db.locks.clear(); const r3 = await runMetaSync(s.deps, 'int-1', { ...OPTS, mode: 'full' }); assert.equal(r3.stats.window!.since, '2026-09-05');
  assert.equal(s.db.t.sync_runs.length, 3);
}
{
  // a configured history range is honoured on the first sync
  const s = scenario({ config: { days_back: 30 } }); const r = await runMetaSync(s.deps, 'int-1', OPTS); assert.equal(r.stats.window!.since, '2026-11-04');
}
{
  // pause when out of time, then resume exactly where it stopped (no page read twice, none skipped)
  const s = scenario({ campaignPages: [[{ id: '1', name: 'A' }], [{ id: '2', name: 'B' }]], pages: [insightRows('1', '2026-10-01', 2), insightRows('2', '2026-10-01', 2), insightRows('3', '2026-10-01', 2)] });
  const r1 = await runMetaSync(s.deps, 'int-1', { ...OPTS, maxPages: 2 });
  assert.equal(r1.status, 'partial'); assert.equal(r1.done, false); assert.equal(s.integ().status, 'connected'); assert.equal(s.integ().sync_lock_until, null);
  assert.equal((s.integ().sync_state as { phase: string }).phase, 'insights', 'paused part-way, after the campaign list and before all results were read');
  const seenWindow = (s.integ().sync_state as { since: string }).since;
  let guard = 0; let last = r1; const readPages: string[] = [];
  while (!last.done && guard++ < 10) { s.db.locks.clear(); s.tick(60_000); s.calls.length = 0; last = await runMetaSync(s.deps, 'int-1', { ...OPTS, maxPages: 2 }); readPages.push(...s.calls.filter((c) => c !== 'account')); }
  assert.equal(last.status, 'success'); assert.equal((s.integ().sync_state as { since: string }).since, seenWindow, 'the resumed run keeps the original window');
  const allInsights = s.upserts.flatMap((u) => u.insights) as { campaign_external_id: string }[];
  assert.equal(allInsights.length, 6); assert.deepEqual([...new Set(allInsights.map((i) => i.campaign_external_id))].sort(), ['1', '2', '3']);
  assert.equal(new Set(readPages).size, readPages.length, 'no page was read twice while resuming');
  assert.equal((s.integ().sync_state as { phase: string }).phase, 'idle');
}
{
  // exclusive: a second run while one is in progress does nothing
  const s = scenario(); s.db.locks.add('int-1'); const r = await runMetaSync(s.deps, 'int-1', OPTS);
  assert.equal(r.status, 'locked'); assert.equal(s.calls.length, 0); assert.equal(s.db.t.sync_runs.length, 0);
}
{
  // currency mismatch: nothing is imported, the user is told, and it needs attention
  const s = scenario({ currency: 'USD' }); const r = await runMetaSync(s.deps, 'int-1', OPTS);
  assert.equal(r.status, 'error'); assert.ok(/USD/.test(r.error!) && /PKR/.test(r.error!)); assert.ok(r.needsAttention); assert.equal(s.integ().status, 'needs_attention'); assert.equal(s.upserts.length, 0);
  assert.ok(!s.calls.some((c) => c.startsWith('insights')), 'no results may be read from an account in another currency');
  assert.ok(/conversion rate/i.test(r.error!), 'the user is told how to fix it');
  // with a rate set, spend and purchase value are converted; counts are not
  const withRate = scenario({ currency: 'USD', config: { fx_rate: 285 }, pages: [[{ campaign_id: '1', campaign_name: 'C', date_start: '2026-11-02', spend: '10', impressions: '100', reach: '90', inline_link_clicks: '5', actions: [{ action_type: 'purchase', value: '2' }], action_values: [{ action_type: 'purchase', value: '40' }] }]] });
  const rc = await runMetaSync(withRate.deps, 'int-1', OPTS);
  assert.equal(rc.status, 'success'); assert.deepEqual(rc.stats.fx, { from: 'USD', to: 'PKR', rate: 285 });
  const sent = withRate.upserts.flatMap((u) => u.insights)[0] as { spend: number; attributed_value: number; purchases: number; impressions: number };
  assert.deepEqual([sent.spend, sent.attributed_value, sent.purchases, sent.impressions], [2850, 11400, 2, 100]);
  assert.equal((withRate.integ().config as { fx_rate: number }).fx_rate, 285, 'a sync keeps the user\'s rate');
  // a rate is ignored when the currencies already match (never applied twice)
  const same = scenario({ currency: 'PKR', config: { fx_rate: 285 }, pages: [insightRows('1', '2026-10-01', 1)] }); await runMetaSync(same.deps, 'int-1', OPTS);
  assert.equal((same.upserts.flatMap((u) => u.insights)[0] as { spend: number }).spend, 10); 
}
{
  // expired token (known locally) stops before any call to Meta
  const s = scenario({ expiresAt: '2026-12-01T00:00:00Z' }); const r = await runMetaSync(s.deps, 'int-1', OPTS);
  assert.equal(r.status, 'error'); assert.ok(r.needsAttention && /expired/i.test(r.error!)); assert.equal(s.integ().status, 'needs_attention'); assert.equal(s.calls.length, 0);
  // Meta says the token is invalid
  const s2 = scenario({ accountError: new MetaError('auth', 'Meta rejected the saved sign-in') }); const r2 = await runMetaSync(s2.deps, 'int-1', OPTS);
  assert.equal(r2.status, 'error'); assert.equal(s2.integ().status, 'needs_attention'); assert.equal(s2.integ().last_error, 'Meta rejected the saved sign-in');
  // a temporary Meta problem does not flag the connection
  const s3 = scenario({ accountError: new MetaError('server', 'temporary') }); const r3 = await runMetaSync(s3.deps, 'int-1', OPTS);
  assert.equal(r3.status, 'error'); assert.equal(s3.integ().status, 'connected'); assert.ok(!r3.needsAttention);
  // wrong provider / disconnected
  const s4 = scenario({ status: 'disconnected' }); assert.equal((await runMetaSync(s4.deps, 'int-1', OPTS)).status, 'error'); assert.equal(s4.calls.length, 0);
  const s5 = scenario(); s5.integ().provider = 'woocommerce'; assert.equal((await runMetaSync(s5.deps, 'int-1', OPTS)).status, 'error'); assert.equal(s5.calls.length, 0);
}
{
  // junk rows from Meta are counted, not imported; row failures reported by the database make the run "partial"
  const s = scenario({ pages: [[...insightRows('1', '2026-10-01', 1), { campaign_id: 'bad', date_start: '2026-10-02' }, null]] });
  const r = await runMetaSync(s.deps, 'int-1', OPTS); assert.equal(r.stats.skipped_invalid, 2); assert.equal(r.stats.metrics.inserted, 1);
  const s2 = scenario(); s2.db.setRpc(() => ({ data: { campaigns_inserted: 0, campaigns_updated: 0, metrics_inserted: 0, metrics_updated: 0, metrics_skipped_manual: 0, failed: [{ external_id: '1 2026-10-01', error: 'boom' }] }, error: null }));
  const r2 = await runMetaSync(s2.deps, 'int-1', OPTS); assert.equal(r2.status, 'partial'); assert.ok(r2.done); assert.equal(s2.integ().last_sync_status, 'partial'); assert.equal(s2.integ().status, 'connected');
}

// ================= service: sign-in, account choice, connect =================
function service(over: { meta?: boolean; accounts?: unknown[]; graphFail?: boolean } = {}) {
  const db = fakeDb(); db.t.projects.push(projectRow());
  const g = graph((u) => {
    if (over.graphFail) return { status: 400, body: { error: { code: 190, message: 'bad' } } };
    if (u.pathname.endsWith('/oauth/access_token')) return { body: u.searchParams.get('grant_type') === 'fb_exchange_token' ? { access_token: 'LONGTOKEN', expires_in: 5184000 } : { access_token: 'SHORTTOKEN' } };
    if (u.pathname.endsWith('/me')) return { body: { id: '555', name: 'Umer' } };
    if (u.pathname.endsWith('/me/adaccounts')) return { body: { data: over.accounts ?? [{ account_id: '111111', name: 'Dahab PK', currency: 'PKR', account_status: 1, timezone_name: 'Asia/Karachi' }, { account_id: '222222', name: 'Euro', currency: 'EUR', account_status: 1 }, { account_id: '333333', name: 'Old', currency: 'PKR', account_status: 101 }] } };
    return { status: 404, body: {} };
  });
  const svc = createIntegrationService({ admin: db.admin, request: g.request, keys: { current: key }, now: () => new Date('2026-12-03T10:00:00Z'), sleep: noSleep, ...(over.meta === false ? {} : { meta: APP }) });
  return { svc, db, g };
}
const REDIRECT = 'https://app.example/api/integrations/meta/callback';
const startFlow = async (s: ReturnType<typeof service>, extra: { integrationId?: string } = {}) => {
  const st = await s.svc.metaStart({ userId: USER, projectId: PROJECT, redirectUri: REDIRECT, ...extra });
  return { st, state: new URL(st.url).searchParams.get('state')! };
};
{
  const s = service();
  const { st, state } = await startFlow(s);
  assert.ok(st.url.startsWith('https://www.facebook.com/v23.0/dialog/oauth')); assert.ok(st.nonce.length >= 20);
  // the callback must prove it belongs to this user AND this browser
  const cb = (over: Partial<{ userId: string; code: string; state: string; nonce: string | undefined }> = {}) => s.svc.metaCallback({ userId: USER, code: 'CODE', state, nonce: st.nonce, redirectUri: REDIRECT, ...over });
  for (const bad of [{ userId: 'someone-else' }, { nonce: undefined }, { nonce: 'wrong-nonce-value-1234567' }, { state: state.slice(0, -2) + 'xx' }, { state: 'garbage' }]) assert.equal(((await rejects(cb(bad))) as ServiceError).code, 'oauth_state', `accepted: ${JSON.stringify(bad)}`);
  assert.equal(((await rejects(cb({ code: '' }))) as ServiceError).code, 'oauth_denied');
  assert.equal(s.db.t.meta_oauth_sessions.length, 0, 'nothing is stored for a rejected callback');
  const r = await cb(); assert.equal(r.projectId, PROJECT); assert.equal(r.integrationId, null);
  // the token is parked encrypted: not in plaintext anywhere in the stored row
  const parked = s.db.t.meta_oauth_sessions[0]; assert.ok(!JSON.stringify(parked).includes('LONGTOKEN') && !JSON.stringify(parked).includes('SHORTTOKEN'));
  assert.equal(decryptJson<{ access_token: string }>(parked.ciphertext as string, { current: key }, `meta-session:${parked.id}`).value.access_token, 'LONGTOKEN');
  assert.throws(() => decryptJson(parked.ciphertext as string, { current: key }, 'meta-session:other'), /could not be decrypted/, 'session ciphertext must be bound to its id');
  // the choice list never contains the token, and only same-currency, open accounts are selectable
  const info = await s.svc.metaSession({ userId: USER, sessionId: r.sessionId });
  assert.ok(!JSON.stringify(info).includes('TOKEN'));
  assert.deepEqual(info.accounts.map((a) => [a.id, a.selectable, a.needsRate]), [['act_111111', true, false], ['act_222222', true, true], ['act_333333', true, false]].map(([i, , n]) => [i, i !== 'act_333333', n]));
  assert.ok(/EUR/.test(info.accounts[1].reason!) && /rate/i.test(info.accounts[1].reason!) && /closed/i.test(info.accounts[2].reason!));
  assert.equal(((await rejects(s.svc.metaSession({ userId: 'other', sessionId: r.sessionId }))) as ServiceError).code, 'session_expired', 'another user cannot read this session');
  // connect: validates the choice, stores the token encrypted under the integration id, single use
  for (const [acct, code] of [['act_999', 'invalid_input'], ['act_222222', 'currency_mismatch'], ['act_333333', 'invalid_input']] as const) assert.equal(((await rejects(s.svc.connectMeta({ userId: USER, sessionId: r.sessionId, adAccountId: acct }))) as ServiceError).code, code);
  assert.equal(s.db.t.integrations.length, 0, 'a refused choice creates nothing');
  for (const bad of [0, -5, 1e9, Number.NaN]) assert.equal(((await rejects(s.svc.connectMeta({ userId: USER, sessionId: r.sessionId, adAccountId: 'act_222222', fxRate: bad }))) as ServiceError).code, 'currency_mismatch', `rate ${bad} accepted`);
  assert.equal(s.db.t.integrations.length, 0);
  const eur = await s.svc.connectMeta({ userId: USER, sessionId: r.sessionId, adAccountId: 'act_222222', fxRate: 310.5 });
  assert.equal((s.db.t.integrations[0].config as { fx_rate: number }).fx_rate, 310.5); assert.equal((s.db.t.integrations[0].config as { currency: string }).currency, 'EUR');
  s.db.t.integrations.length = 0; s.db.t.integration_secrets.length = 0; void eur;
  const r0 = await (async () => { const f = await startFlow(s); return s.svc.metaCallback({ userId: USER, code: 'C0', state: f.state, nonce: f.st.nonce, redirectUri: REDIRECT }); })();
  void r0;
  const c = await s.svc.connectMeta({ userId: USER, sessionId: r0.sessionId, adAccountId: 'act_111111', fxRate: 999 });
  assert.equal((s.db.t.integrations[0].config as { fx_rate: number | null }).fx_rate, null, 'a rate is never stored for an account in the project currency');
  const integ = s.db.t.integrations[0]; assert.equal(integ.provider, 'meta_ads'); assert.equal(integ.external_account_id, 'act_111111'); assert.equal(integ.status, 'connected'); assert.equal(integ.display_name, 'Meta Ads · Dahab PK');
  assert.ok(!JSON.stringify(integ).includes('TOKEN'), 'token in the integrations row');
  assert.equal((integ.config as { currency: string }).currency, 'PKR'); assert.ok((integ.config as { token_expires_at: string }).token_expires_at);
  const sec = s.db.t.integration_secrets[0]; assert.ok(!JSON.stringify(sec).includes('LONGTOKEN'));
  assert.equal(decryptJson<{ access_token: string }>(sec.ciphertext as string, { current: key }, aadFor(c.id)).value.access_token, 'LONGTOKEN');
  assert.equal(s.db.t.meta_oauth_sessions.length, 0, 'session is single-use');
  assert.equal(((await rejects(s.svc.connectMeta({ userId: USER, sessionId: r.sessionId, adAccountId: 'act_111111' }))) as ServiceError).code, 'session_expired');
  // connecting the same account again is refused; after disconnect it is reused (history kept)
  const again = await (async () => { const f = await startFlow(s); return s.svc.metaCallback({ userId: USER, code: 'C2', state: f.state, nonce: f.st.nonce, redirectUri: REDIRECT }); })();
  assert.equal(((await rejects(s.svc.connectMeta({ userId: USER, sessionId: again.sessionId, adAccountId: 'act_111111' }))) as ServiceError).code, 'already_connected');
  await s.svc.disconnect({ userId: USER, integrationId: c.id });
  assert.equal(s.db.t.integration_secrets.length, 0, 'disconnect deletes the token'); assert.equal(s.db.t.integrations[0].status, 'disconnected');
  const c2 = await s.svc.connectMeta({ userId: USER, sessionId: again.sessionId, adAccountId: 'act_111111' });
  assert.equal(c2.id, c.id); assert.equal(s.db.t.integrations.length, 1); assert.equal(s.db.t.integrations[0].status, 'connected');
  // renewing (token expired): same account only
  const f3 = await startFlow(s, { integrationId: c.id });
  const r3 = await s.svc.metaCallback({ userId: USER, code: 'C3', state: f3.state, nonce: f3.st.nonce, redirectUri: REDIRECT }); assert.equal(r3.integrationId, c.id);
  const i3 = await s.svc.metaSession({ userId: USER, sessionId: r3.sessionId }); assert.deepEqual(i3.accounts.filter((a) => a.selectable).map((a) => a.id), ['act_111111']);
  s.db.t.integrations[0].status = 'needs_attention'; s.db.t.integrations[0].last_error = 'expired';
  await s.svc.connectMeta({ userId: USER, sessionId: r3.sessionId, adAccountId: 'act_111111' });
  assert.equal(s.db.t.integrations[0].status, 'connected'); assert.equal(s.db.t.integrations[0].last_error, null);
}
{
  // not configured / hostile inputs
  const s = service({ meta: false });
  assert.equal(((await rejects(s.svc.metaStart({ userId: USER, projectId: PROJECT, redirectUri: REDIRECT }))) as ServiceError).code, 'not_configured');
  const s2 = service();
  assert.equal(((await rejects(s2.svc.metaStart({ userId: USER, projectId: 'someone-elses-project', redirectUri: REDIRECT }))) as ServiceError).code, 'not_found', 'cannot start a sign-in for a project you do not own');
  assert.equal(((await rejects(s2.svc.metaStart({ userId: 'intruder', projectId: PROJECT, redirectUri: REDIRECT }))) as ServiceError).code, 'not_found');
  s2.db.t.integrations.push({ id: 'woo-1', user_id: USER, project_id: PROJECT, provider: 'woocommerce', display_name: 'W', external_account_id: 'w.example', status: 'connected', config: {}, sync_state: {}, last_sync_at: null });
  assert.equal(((await rejects(s2.svc.metaStart({ userId: USER, projectId: PROJECT, integrationId: 'woo-1', redirectUri: REDIRECT }))) as ServiceError).code, 'wrong_provider', 'a WooCommerce connection cannot be "renewed" with Meta');
  s2.db.t.integrations.push({ id: 'm9', user_id: USER, project_id: PROJECT, provider: 'meta_ads', display_name: 'M', external_account_id: 'act_111111', status: 'connected', config: {}, sync_state: {}, last_sync_at: null });
  assert.equal(((await rejects(s2.svc.reconnectWoo({ userId: USER, integrationId: 'm9', key: 'a', secret: 'b' }))) as ServiceError).code, 'wrong_provider', 'API keys cannot be pushed onto a Meta connection');
  // Meta refuses the code: the user sees a safe message and nothing is stored
  const s3 = service({ graphFail: true }); const f = await startFlow(s3);
  const e = (await rejects(s3.svc.metaCallback({ userId: USER, code: 'C', state: f.state, nonce: f.st.nonce, redirectUri: REDIRECT }))) as ServiceError;
  assert.equal(e.code, 'auth'); assert.equal(s3.db.t.meta_oauth_sessions.length, 0);
  // settings: Meta integrations accept only their own two settings
  const s4 = service(); s4.db.t.integrations.push({ id: 'm1', user_id: USER, project_id: PROJECT, provider: 'meta_ads', display_name: 'M', external_account_id: 'act_111111', status: 'connected', config: { currency: 'PKR', token_expires_at: '2027-01-01T00:00:00Z' }, sync_state: {}, last_sync_at: null });
  await s4.svc.updateSettings({ userId: USER, integrationId: 'm1', config: { days_back: 30, sync_interval_hours: 12 } });
  assert.deepEqual(s4.db.t.integrations[0].config, { currency: 'PKR', token_expires_at: '2027-01-01T00:00:00Z', days_back: 30, sync_interval_hours: 12 }, 'saving settings keeps server-written fields');
  // changing the conversion rate re-reads the whole history window on the next sync, and clears a "needs a rate" stop
  Object.assign(s4.db.t.integrations[0], { status: 'needs_attention', last_error: 'set a rate', sync_state: { phase: 'insights', history_loaded: true, since: '2026-11-01', until: '2026-11-30' } });
  await s4.svc.updateSettings({ userId: USER, integrationId: 'm1', config: { fx_rate: 283 } });
  assert.equal((s4.db.t.integrations[0].config as { fx_rate: number }).fx_rate, 283); assert.equal(s4.db.t.integrations[0].status, 'connected'); assert.equal(s4.db.t.integrations[0].last_error, null);
  assert.deepEqual([(s4.db.t.integrations[0].sync_state as { history_loaded: boolean }).history_loaded, (s4.db.t.integrations[0].sync_state as { phase: string }).phase], [false, 'idle']);
  s4.db.t.integrations[0].sync_state = { history_loaded: true, phase: 'idle' }; await s4.svc.updateSettings({ userId: USER, integrationId: 'm1', config: { fx_rate: 283 } });
  assert.equal((s4.db.t.integrations[0].sync_state as { history_loaded: boolean }).history_loaded, true, 'saving the same rate must not trigger a re-read');
  assert.equal(((await rejects(s4.svc.updateSettings({ userId: USER, integrationId: 'm1', config: { status_map: {} , days_back: 1 } }))) as ServiceError).code, 'invalid_settings');
  assert.equal(((await rejects(s4.svc.updateSettings({ userId: 'intruder', integrationId: 'm1', config: { days_back: 30 } }))) as ServiceError).code, 'not_found');
}
console.log('Meta Ads tests passed');
