// Integration operations (connect, test, reconnect, disconnect, settings, sync). Free of framework imports so it can be unit/integration tested;
// the server entry point (src/lib/server/integrations.ts) binds the real dependencies. Every method re-checks ownership itself.
import type { SupabaseClient } from '@supabase/supabase-js';
import { aadFor, decryptJson, encryptJson, type KeyRing } from './crypto.ts';
import { wooConfigSchema, resolveWooConfig } from './config.ts';
import { normalizeStoreUrl, UrlError, type RequestFn } from './ssrf.ts';
import { createWooClient, WooError, type WooClient } from './woo-client.ts';
import { planOrInternal, ServiceError, type ServiceCode } from './service-errors.ts';
import { createMetaService, type MetaDeps } from './meta-service.ts';
import { metaSettingsSchema, resolveMetaConfig } from './meta-config.ts';
import type { MetaSyncResult } from './meta-sync.ts';
import { runSync, type MissedOrdersHook, type IntegrationRow, type SyncOptions, type SyncResult } from './sync-engine.ts';

export { ServiceError, type ServiceCode } from './service-errors.ts';
export interface ServiceDeps { admin: SupabaseClient; request: RequestFn; keys: KeyRing; now?: () => Date; sleep?: (ms: number) => Promise<void>; allowInsecure?: boolean; meta?: MetaDeps; onMissedOrders?: MissedOrdersHook }   // allowInsecure: TESTS ONLY

const fromWoo = (e: unknown): never => {
  if (e instanceof WooError) {
    const map: Record<string, ServiceCode> = { auth: 'auth', forbidden: 'forbidden', not_found: 'not_found', rate_limited: 'rate_limited_store', server: 'server', network: 'network', invalid_response: 'invalid_response', blocked: 'blocked', too_large: 'too_large' };
    throw new ServiceError(map[e.kind] ?? 'internal', e.message, e.kind === 'auth' || e.kind === 'forbidden' ? 400 : e.kind === 'not_found' ? 404 : 502);
  }
  throw e;
};
const cleanSecret = (v: unknown, label: string) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new ServiceError('invalid_input', `Enter the ${label}`);
  if (s.length > 200 || /\s/.test(s)) throw new ServiceError('invalid_input', `The ${label} looks invalid`);
  return s;
};

export function createIntegrationService(deps: ServiceDeps) {
  const { admin } = deps;
  const now = deps.now ?? (() => new Date());
  const storeOpts = { allowHttp: !!deps.allowInsecure };
  const wooFor = (baseUrl: string, key: string, secret: string): WooClient =>
    createWooClient({ baseUrl, key, secret, request: deps.request, allowPrivate: !!deps.allowInsecure, sleep: deps.sleep });

  async function limit(key: string, max: number, windowSec: number) {
    const { data, error } = await admin.rpc('rate_limit_hit', { p_key: key, p_limit: max, p_window_seconds: windowSec });
    if (error) throw new ServiceError('internal', 'Could not check rate limits', 500);
    if (!data) throw new ServiceError('rate_limited', 'Too many attempts. Please wait a minute and try again.', 429);
  }
  async function projectOf(userId: string, projectId: string) {
    const { data, error } = await admin.from('projects').select('id,user_id,currency,timezone').eq('id', projectId).eq('user_id', userId).maybeSingle();
    if (error) throw new ServiceError('server_error', `Could not read the project (${error.code ?? 'error'}: ${error.message}). Check that migrations 0007 and 0008 were run and that the server's service-role key belongs to this same Supabase project.`, 500);
    if (!data) {
      // Diagnose without leaking anything: does the admin client see ANY project? If not, it is not bypassing Row Level Security (wrong key type).
      const { count } = await admin.from('projects').select('id', { count: 'exact', head: true });
      if (!count) throw new ServiceError('server_error', 'Project not found. The server cannot see any projects, which means its service-role key is not the real secret (admin) key of this Supabase project (a publishable or anon key will not work). Fix the key in the server environment and redeploy.', 500);
      throw new ServiceError('not_found', 'Project not found for the account you are signed in with. Sign out, sign in again, and open the project from the Projects list.', 404);
    }
    return data as { id: string; user_id: string; currency: string; timezone: string };
  }
  async function integrationOf(userId: string, id: string): Promise<IntegrationRow & { project_id: string }> {
    const { data } = await admin.from('integrations').select('id,user_id,project_id,provider,display_name,external_account_id,status,config,sync_state,last_sync_at').eq('id', id).eq('user_id', userId).maybeSingle();
    if (!data) throw new ServiceError('not_found', 'Integration not found', 404);
    return data as IntegrationRow;
  }
  async function storeSecrets(integrationId: string, userId: string, key: string, secret: string) {
    const ciphertext = encryptJson({ consumer_key: key, consumer_secret: secret }, deps.keys.current, aadFor(integrationId));
    const { error } = await admin.from('integration_secrets').upsert({ integration_id: integrationId, user_id: userId, ciphertext, key_version: 1, updated_at: now().toISOString() });
    if (error) throw new ServiceError('internal', 'Could not store the credentials', 500);
  }
  async function loadSecrets(integrationId: string): Promise<{ consumer_key: string; consumer_secret: string }> {
    const { data } = await admin.from('integration_secrets').select('ciphertext').eq('integration_id', integrationId).maybeSingle();
    if (!data) throw new WooError('auth', 'This integration has no stored credentials. Reconnect it with your API keys.');
    const { value, usedPrevious } = decryptJson<{ consumer_key: string; consumer_secret: string }>(data.ciphertext, deps.keys, aadFor(integrationId));
    if (usedPrevious) await storeSecrets(integrationId, (await admin.from('integrations').select('user_id').eq('id', integrationId).single()).data!.user_id, value.consumer_key, value.consumer_secret);   // re-encrypt under the current key
    return value;
  }
  const parseStore = (url: string) => { try { return normalizeStoreUrl(url, storeOpts); } catch (e) { if (e instanceof UrlError) throw new ServiceError('invalid_url', e.message); throw e; } };

  async function inspect(userId: string, project: { currency: string }, store: { baseUrl: string; host: string }, key: string, secret: string) {
    await limit(`woo-test:${userId}`, 10, 60);
    let info;
    try { info = await wooFor(store.baseUrl, key, secret).inspect(); } catch (e) { fromWoo(e); }
    const currency = info!.currency;
    return { host: store.host, baseUrl: store.baseUrl, currency, currencyMatches: currency === project.currency, productCount: info!.productCount, orderCount: info!.orderCount };
  }

  const metaApi = createMetaService({ admin, keys: deps.keys, request: deps.request, now, sleep: deps.sleep, allowInsecure: !!deps.allowInsecure, meta: deps.meta, limit, projectOf, integrationOf });

  return {
    ...metaApi,
    /** Checks a store and keys without saving anything. */
    async testWoo(i: { userId: string; projectId: string; storeUrl: string; key: string; secret: string }) {
      const project = await projectOf(i.userId, i.projectId);
      const store = parseStore(i.storeUrl);
      const r = await inspect(i.userId, project, store, cleanSecret(i.key, 'consumer key'), cleanSecret(i.secret, 'consumer secret'));
      return { ...r, projectCurrency: project.currency };
    },

    async connectWoo(i: { userId: string; projectId: string; storeUrl: string; key: string; secret: string; displayName?: string }) {
      const project = await projectOf(i.userId, i.projectId);
      const store = parseStore(i.storeUrl);
      const key = cleanSecret(i.key, 'consumer key'), secret = cleanSecret(i.secret, 'consumer secret');
      const name = (i.displayName ?? '').trim().slice(0, 120) || store.host;
      const r = await inspect(i.userId, project, store, key, secret);
      if (!r.currency) throw new ServiceError('currency_unknown', 'Could not read the store currency. Check that the API key can read WooCommerce settings.');
      if (!r.currencyMatches) throw new ServiceError('currency_mismatch', `This store sells in ${r.currency}, but the project uses ${project.currency}. Amounts are never converted. Create a project in ${r.currency} for this store.`);

      const { data: existing } = await admin.from('integrations').select('id,status').eq('project_id', project.id).eq('provider', 'woocommerce').eq('external_account_id', store.host).maybeSingle();
      if (existing && existing.status !== 'disconnected') throw new ServiceError('already_connected', 'This store is already connected to this project.');
      let id: string;
      if (existing) {                                                          // reconnecting a store that was disconnected earlier: keep its history
        id = existing.id;
        await storeSecrets(id, i.userId, key, secret);
        const { error } = await admin.from('integrations').update({ status: 'connected', last_error: null, display_name: name }).eq('id', id);
        if (error) { await admin.from('integration_secrets').delete().eq('integration_id', id); throw planOrInternal(error); }
      } else {
        const { data, error } = await admin.from('integrations').insert({ user_id: i.userId, project_id: project.id, provider: 'woocommerce', display_name: name, external_account_id: store.host, status: 'connected', config: { store_base_url: store.baseUrl } }).select('id').single();
        if (error || !data) throw planOrInternal(error);
        id = data.id;
        try { await storeSecrets(id, i.userId, key, secret); } catch (e) { await admin.from('integrations').delete().eq('id', id); throw e; }
      }
      return { id, displayName: name, host: store.host, productCount: r.productCount, orderCount: r.orderCount };
    },

    /** New keys for an existing integration of the SAME store (keys expired, rotated or revoked). */
    async reconnectWoo(i: { userId: string; integrationId: string; key: string; secret: string }) {
      const integ = await integrationOf(i.userId, i.integrationId);
      if (integ.provider !== 'woocommerce') throw new ServiceError('wrong_provider', 'Meta Ads connections are renewed with "Reconnect with Meta", not with API keys.');
      const project = await projectOf(i.userId, integ.project_id);
      const cfg = (integ.config ?? {}) as { store_base_url?: string };
      const store = parseStore(cfg.store_base_url ?? `https://${integ.external_account_id}`);
      if (store.host !== integ.external_account_id) throw new ServiceError('wrong_store', 'These keys are for a different store. Add that store as a new integration.');
      const key = cleanSecret(i.key, 'consumer key'), secret = cleanSecret(i.secret, 'consumer secret');
      const r = await inspect(i.userId, project, store, key, secret);
      if (r.currency && !r.currencyMatches) throw new ServiceError('currency_mismatch', `This store sells in ${r.currency}, but the project uses ${project.currency}.`);
      await storeSecrets(integ.id, i.userId, key, secret);
      const { error } = await admin.from('integrations').update({ status: 'connected', last_error: null }).eq('id', integ.id);
      if (error) throw planOrInternal(error);
      return { id: integ.id };
    },

    /** Deletes the stored credentials and stops syncing. Everything already imported stays. */
    async disconnect(i: { userId: string; integrationId: string }) {
      const integ = await integrationOf(i.userId, i.integrationId);
      await admin.from('integration_secrets').delete().eq('integration_id', integ.id);
      const { error } = await admin.from('integrations').update({ status: 'disconnected', sync_lock_until: null, last_error: null }).eq('id', integ.id);
      if (error) throw new ServiceError('internal', 'Could not disconnect', 500);
      return { id: integ.id };
    },

    async updateSettings(i: { userId: string; integrationId: string; displayName?: string; config?: unknown }) {
      const integ = await integrationOf(i.userId, i.integrationId);
      const patch: Record<string, unknown> = {};
      if (i.displayName !== undefined) {
        const n = String(i.displayName).trim();
        if (!n || n.length > 120) throw new ServiceError('invalid_settings', 'The name must be 1 to 120 characters');
        patch.display_name = n;
      }
      if (i.config !== undefined) {
        const parsed = (integ.provider === 'meta_ads' ? metaSettingsSchema : wooConfigSchema).safeParse(i.config);
        if (!parsed.success) throw new ServiceError('invalid_settings', parsed.error.issues[0]?.message ?? 'Invalid settings');
        patch.config = { ...(integ.config as object ?? {}), ...parsed.data };       // keeps internal keys such as store_base_url
      }
      if (integ.provider === 'meta_ads' && patch.config) {
        const was = (integ.config as { fx_rate?: number | null } | null)?.fx_rate ?? null, now2 = (patch.config as { fx_rate?: number | null }).fx_rate ?? null;
        if (was !== now2) {                                                                // a new rate applies to ALL imported history: re-read the whole history window on the next sync
          patch.sync_state = { ...((integ.sync_state ?? {}) as object), history_loaded: false, phase: 'idle' };
          if (integ.status === 'needs_attention') { patch.status = 'connected'; patch.last_error = null; }
        }
      }
      if (Object.keys(patch).length === 0) return { id: integ.id };
      const { error } = await admin.from('integrations').update(patch).eq('id', integ.id);
      if (error) throw new ServiceError('internal', 'Could not save the settings', 500);
      return { id: integ.id, config: integ.provider === 'meta_ads' ? resolveMetaConfig(patch.config) : resolveWooConfig(patch.config) };
    },

    async sync(i: { userId?: string; integrationId: string } & Partial<SyncOptions>): Promise<SyncResult | MetaSyncResult> {
      let integ: IntegrationRow;
      if (i.userId) { await limit(`sync:${i.userId}`, 30, 60); integ = await integrationOf(i.userId, i.integrationId); }
      else { const { data } = await admin.from('integrations').select('id,user_id,project_id,provider,display_name,external_account_id,status,config,sync_state,last_sync_at').eq('id', i.integrationId).maybeSingle(); if (!data) throw new ServiceError('not_found', 'Integration not found', 404); integ = data as IntegrationRow; }
      if (integ.provider === 'meta_ads') return metaApi.syncMeta(integ, i);
      const getWoo = async (row: IntegrationRow) => {
        const secrets = await loadSecrets(row.id);
        const base = ((row.config ?? {}) as { store_base_url?: string }).store_base_url ?? `https://${row.external_account_id}`;
        return wooFor(parseStore(base).baseUrl, secrets.consumer_key, secrets.consumer_secret);
      };
      return runSync({ admin, getWoo, now, onMissedOrders: deps.onMissedOrders }, integ.id, { mode: i.mode ?? 'incremental', trigger: i.trigger ?? 'manual', budgetMs: i.budgetMs ?? 45_000, maxPages: i.maxPages });
    },
    /** Server only: a client for a connected store, used to write an order status back to WooCommerce. */
    async wooClientFor(integrationId: string): Promise<WooClient> {
      const { data } = await admin.from('integrations').select('id,provider,external_account_id,config,status').eq('id', integrationId).maybeSingle();
      const row = data as { id: string; provider: string; external_account_id: string; config: { store_base_url?: string } | null; status: string } | null;
      if (!row || row.provider !== 'woocommerce' || row.status === 'disconnected') throw new WooError('not_found', 'The store connection was not found or is disconnected.');
      const secrets = await loadSecrets(row.id);
      return wooFor(parseStore(row.config?.store_base_url ?? `https://${row.external_account_id}`).baseUrl, secrets.consumer_key, secrets.consumer_secret);
    },
  };
}

export type IntegrationService = ReturnType<typeof createIntegrationService>;
