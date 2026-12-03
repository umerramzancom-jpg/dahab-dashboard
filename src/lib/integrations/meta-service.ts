// Meta Ads operations: sign-in (OAuth), choosing an ad account, connecting, reconnecting and syncing. Composed into the integration service.
// Every method re-checks that the caller owns the project / integration. The Meta access token is encrypted before it is stored, never
// returned to the browser, and never logged.
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { aadFor, decryptJson, encryptJson, type KeyRing } from './crypto.ts';
import { createMetaClient, MetaError, type MetaAdAccount, type MetaClient } from './meta-client.ts';
import { ACCOUNT_STATUS } from './meta-config.ts';
import { newNonce, nonceMatches, signState, STATE_TTL_MS, verifyState } from './meta-oauth.ts';
import { runMetaSync, type MetaSyncOptions, type MetaSyncResult } from './meta-sync.ts';
import type { RequestFn } from './ssrf.ts';
import { planOrInternal, ServiceError, type ServiceCode } from './service-errors.ts';
import type { IntegrationRow } from './sync-engine.ts';

export interface MetaDeps { appId: string; appSecret: string; version: string; baseUrl?: string }
export interface MetaCtx {
  admin: SupabaseClient; keys: KeyRing; request: RequestFn; now: () => Date; sleep?: (ms: number) => Promise<void>; allowInsecure: boolean; meta?: MetaDeps;
  limit: (key: string, max: number, windowSec: number) => Promise<void>;
  projectOf: (userId: string, projectId: string) => Promise<{ id: string; currency: string; timezone: string }>;
  integrationOf: (userId: string, id: string) => Promise<IntegrationRow & { project_id: string }>;
}
interface SessionPayload { access_token: string; expires_at: string | null; meta_user_id: string; meta_user_name: string; accounts: MetaAdAccount[] }
interface StoredToken { access_token: string; expires_at: string | null; meta_user_id?: string }
const SESSION_MINUTES = 15;
const CLOSED = new Set([100, 101, 202]);

const fromMeta = (e: unknown): never => {
  if (e instanceof MetaError) {
    const map: Record<string, ServiceCode> = { auth: 'auth', permission: 'forbidden', rate_limited: 'rate_limited_store', server: 'server', network: 'network', invalid_request: 'invalid_response', invalid_response: 'invalid_response', too_large: 'too_large', blocked: 'blocked' };
    throw new ServiceError(map[e.kind] ?? 'internal', e.message, e.kind === 'auth' || e.kind === 'permission' ? 400 : 502);
  }
  throw e;
};

export function createMetaService(ctx: MetaCtx) {
  const { admin, keys, now } = ctx;
  const clientFor = (): MetaClient => {
    if (!ctx.meta) throw new ServiceError('not_configured', 'Meta Ads is not set up on this server yet. The administrator needs to add the Meta app ID and secret (see docs/DEPLOYMENT.md, "Meta Ads setup").', 503);
    return createMetaClient({ ...ctx.meta, request: ctx.request, sleep: ctx.sleep, allowPrivate: ctx.allowInsecure });
  };
  const putSecrets = async (integrationId: string, userId: string, t: StoredToken) => {
    const { error } = await admin.from('integration_secrets').upsert({ integration_id: integrationId, user_id: userId, ciphertext: encryptJson(t, keys.current, aadFor(integrationId)), key_version: 1, updated_at: now().toISOString() });
    if (error) throw new ServiceError('internal', 'Could not store the Meta sign-in', 500);
  };
  async function loadToken(integrationId: string, userId: string): Promise<StoredToken> {
    const { data } = await admin.from('integration_secrets').select('ciphertext').eq('integration_id', integrationId).maybeSingle();
    if (!data) throw new MetaError('auth', 'This integration has no stored Meta sign-in. Reconnect Meta Ads.');
    const { value, usedPrevious } = decryptJson<StoredToken>(data.ciphertext, keys, aadFor(integrationId));
    if (usedPrevious) await putSecrets(integrationId, userId, value);                       // re-encrypt under the current key
    return value;
  }
  const sessionAad = (id: string) => `meta-session:${id}`;
  async function loadSession(userId: string, sessionId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) throw new ServiceError('session_expired', 'This Meta sign-in is no longer valid. Start again.', 400);
    const { data } = await admin.from('meta_oauth_sessions').select('id,user_id,project_id,integration_id,ciphertext,expires_at').eq('id', sessionId).eq('user_id', userId).maybeSingle();
    if (!data || new Date(data.expires_at).getTime() <= now().getTime()) throw new ServiceError('session_expired', 'This Meta sign-in has expired. Start again with "Connect Meta Ads".', 400);
    return { row: data as { id: string; project_id: string; integration_id: string | null }, payload: decryptJson<SessionPayload>(data.ciphertext, keys, sessionAad(data.id)).value };
  }

  return {
    /** Step 1: where to send the user, plus the nonce the route must keep in a cookie. */
    async metaStart(i: { userId: string; projectId: string; integrationId?: string | null; redirectUri: string }) {
      const client = clientFor();
      await ctx.limit(`meta-start:${i.userId}`, 20, 60);
      const project = await ctx.projectOf(i.userId, i.projectId);
      if (i.integrationId) { const integ = await ctx.integrationOf(i.userId, i.integrationId); if (integ.provider !== 'meta_ads' || integ.project_id !== project.id) throw new ServiceError('wrong_provider', 'This is not a Meta Ads integration of this project.', 400); }
      const nonce = newNonce();
      const state = signState({ u: i.userId, p: project.id, i: i.integrationId ?? null, n: nonce, e: now().getTime() + STATE_TTL_MS }, keys.current);
      return { url: client.authorizationUrl({ redirectUri: i.redirectUri, state }), nonce };
    },

    /** Step 2: Meta sent the user back with a code. Verifies everything, exchanges it, and parks the token (encrypted) until an ad account is chosen. */
    async metaCallback(i: { userId: string; code: string; state: string; nonce: string | undefined; redirectUri: string }) {
      const st = verifyState(i.state, keys.current, now().getTime());
      if (!st || st.u !== i.userId || !nonceMatches(i.nonce, st.n)) throw new ServiceError('oauth_state', 'The Meta sign-in could not be verified (it may have expired, or was started in another browser). Start again.', 400);
      if (!i.code || i.code.length > 1000) throw new ServiceError('oauth_denied', 'Meta did not return an authorisation code.', 400);
      await ctx.limit(`meta-callback:${i.userId}`, 10, 60);
      const project = await ctx.projectOf(i.userId, st.p);
      const client = clientFor();
      let accounts: MetaAdAccount[], me, long;
      try {
        const short = await client.exchangeCode(i.code, i.redirectUri);
        long = await client.extendToken(short.accessToken);
        me = await client.me(long.accessToken);
        accounts = await client.adAccounts(long.accessToken);
      } catch (e) { return fromMeta(e); }
      if (st.i) { const integ = await ctx.integrationOf(i.userId, st.i); if (integ.provider !== 'meta_ads') throw new ServiceError('wrong_provider', 'This is not a Meta Ads integration.', 400); }
      await admin.from('meta_oauth_sessions').delete().eq('user_id', i.userId).lt('expires_at', now().toISOString());     // tidy up old sign-ins
      const id = randomUUID();
      const payload: SessionPayload = { access_token: long.accessToken, expires_at: long.expiresAt, meta_user_id: me.id, meta_user_name: me.name, accounts };
      const { error } = await admin.from('meta_oauth_sessions').insert({ id, user_id: i.userId, project_id: project.id, integration_id: st.i, ciphertext: encryptJson(payload, keys.current, sessionAad(id)), expires_at: new Date(now().getTime() + SESSION_MINUTES * 60_000).toISOString() });
      if (error) throw new ServiceError('internal', 'Could not save the Meta sign-in', 500);
      return { sessionId: id, projectId: project.id, integrationId: st.i };
    },

    /** Step 3a: what the user may choose from. Never includes the token. */
    async metaSession(i: { userId: string; sessionId: string }) {
      const { row, payload } = await loadSession(i.userId, i.sessionId);
      const project = await ctx.projectOf(i.userId, row.project_id);
      let renewing: { id: string; account: string } | null = null;
      if (row.integration_id) { const integ = await ctx.integrationOf(i.userId, row.integration_id); renewing = { id: integ.id, account: integ.external_account_id }; }
      return {
        projectCurrency: project.currency, metaUser: payload.meta_user_name, renewing,
        accounts: payload.accounts.map((a) => ({
          id: a.id, name: a.name, currency: a.currency, timezone: a.timezone, statusText: a.status !== null ? (ACCOUNT_STATUS[a.status] ?? `Status ${a.status}`) : 'Unknown',
          needsRate: !!a.currency && a.currency !== project.currency,
          selectable: !(a.status !== null && CLOSED.has(a.status)) && !!a.currency && (!renewing || a.id === renewing.account),
          reason: a.status !== null && CLOSED.has(a.status) ? 'This ad account is closed.' : !a.currency ? 'The account currency could not be read.' : renewing && a.id !== renewing.account ? 'Pick the same ad account this connection was made for.' : a.currency !== project.currency ? `Bills in ${a.currency}; this project uses ${project.currency}. Enter a conversion rate to connect it.` : null,
        })),
      };
    },

    /** Step 3b: the user picked an ad account. Creates (or renews) the integration and stores the token encrypted. */
    async connectMeta(i: { userId: string; sessionId: string; adAccountId: string; displayName?: string; fxRate?: number | null }) {
      await ctx.limit(`meta-connect:${i.userId}`, 10, 60);
      const { row, payload } = await loadSession(i.userId, i.sessionId);
      const project = await ctx.projectOf(i.userId, row.project_id);
      const acct = payload.accounts.find((a) => a.id === i.adAccountId);
      if (!acct) throw new ServiceError('invalid_input', 'Choose one of the ad accounts shown.');
      if (acct.status !== null && CLOSED.has(acct.status)) throw new ServiceError('invalid_input', 'This ad account is closed.');
      if (!acct.currency) throw new ServiceError('currency_unknown', 'Could not read the ad account currency.');
      const existingCfg = row.integration_id ? ((await ctx.integrationOf(i.userId, row.integration_id)).config ?? {}) as { fx_rate?: number | null } : {};
      let fx: number | null = null;                                                           // 1 ad-account unit = fx project units (only when the currencies differ)
      if (acct.currency !== project.currency) {
        fx = i.fxRate ?? existingCfg.fx_rate ?? null;
        if (typeof fx !== 'number' || !Number.isFinite(fx) || fx < 0.000001 || fx > 1_000_000) throw new ServiceError('currency_mismatch', `This ad account bills in ${acct.currency} but the project uses ${project.currency}. Enter the conversion rate: 1 ${acct.currency} = how many ${project.currency}?`);
      }
      const token: StoredToken = { access_token: payload.access_token, expires_at: payload.expires_at, meta_user_id: payload.meta_user_id };
      const cfgPatch = { ad_account_name: acct.name, currency: acct.currency, fx_rate: fx, ...(acct.timezone ? { timezone_name: acct.timezone } : {}), token_expires_at: payload.expires_at };
      const name = (i.displayName ?? '').trim().slice(0, 120) || `Meta Ads · ${acct.name}`.slice(0, 120);
      let id: string;
      if (row.integration_id) {                                                              // renewing an existing connection (token expired or revoked)
        const integ = await ctx.integrationOf(i.userId, row.integration_id);
        if (integ.external_account_id !== acct.id) throw new ServiceError('wrong_account', 'Pick the same ad account this connection was made for, or add a new connection.');
        id = integ.id;
        await putSecrets(id, i.userId, token);
        const { error } = await admin.from('integrations').update({ status: 'connected', last_error: null, config: { ...((integ.config ?? {}) as object), ...cfgPatch } }).eq('id', id);
        if (error) { await admin.from('integration_secrets').delete().eq('integration_id', id); throw planOrInternal(error); }
      } else {
        const { data: existing } = await admin.from('integrations').select('id,status,config').eq('project_id', project.id).eq('provider', 'meta_ads').eq('external_account_id', acct.id).maybeSingle();
        if (existing && existing.status !== 'disconnected') throw new ServiceError('already_connected', 'This ad account is already connected to this project.');
        if (existing) {                                                                      // reconnecting an account that was disconnected earlier: keep its history
          id = existing.id;
          await putSecrets(id, i.userId, token);
          const { error } = await admin.from('integrations').update({ status: 'connected', last_error: null, display_name: name, config: { ...((existing.config ?? {}) as object), ...cfgPatch } }).eq('id', id);
          if (error) { await admin.from('integration_secrets').delete().eq('integration_id', id); throw planOrInternal(error); }
        } else {
          const { data, error } = await admin.from('integrations').insert({ user_id: i.userId, project_id: project.id, provider: 'meta_ads', display_name: name, external_account_id: acct.id, status: 'connected', config: cfgPatch }).select('id').single();
          if (error || !data) throw planOrInternal(error);
          id = data.id;
          try { await putSecrets(id, i.userId, token); } catch (e) { await admin.from('integrations').delete().eq('id', id); throw e; }
        }
      }
      await admin.from('meta_oauth_sessions').delete().eq('id', row.id);                       // single use
      return { id, displayName: name, accountId: acct.id };
    },

    async syncMeta(integ: IntegrationRow, i: Partial<MetaSyncOptions>): Promise<MetaSyncResult> {
      const getClient = async (row: IntegrationRow) => {
        const t = await loadToken(row.id, row.user_id);
        return { client: clientFor(), token: t.access_token, expiresAt: t.expires_at };
      };
      try { return await runMetaSync({ admin, getClient, now }, integ.id, { mode: i.mode ?? 'incremental', trigger: i.trigger ?? 'manual', budgetMs: i.budgetMs ?? 45_000, maxPages: i.maxPages }); }
      catch (e) { return fromMeta(e); }
    },
  };
}
