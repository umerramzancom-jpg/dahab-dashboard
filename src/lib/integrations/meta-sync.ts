// Meta Ads -> Andaza synchronisation: campaigns, then daily campaign insights. Resumable (a checkpoint after every page), exclusive (one run
// per integration at a time), idempotent (re-reading a page changes nothing) and conservative (a failure never deletes what was imported).
// Meta restates recent days (late conversions, attribution), so every ordinary sync re-reads the last RESTATE_DAYS days.
import type { SupabaseClient } from '@supabase/supabase-js';
import { DecryptError } from './crypto.ts';
import { MetaError, type MetaClient } from './meta-client.ts';
import { resolveMetaConfig, RESTATE_DAYS } from './meta-config.ts';
import { convertInsight, dateInZone, mapCampaign, mapInsight, windowFor, type MappedCampaign, type MappedInsight } from './meta-map.ts';
import type { IntegrationRow } from './sync-engine.ts';

export interface MetaSyncState {
  phase?: 'campaigns' | 'insights' | 'idle'; run_started?: string; since?: string; until?: string;
  campaigns_after?: string | null; insights_after?: string | null; history_loaded?: boolean; data_through?: string;
}
export interface MetaSyncStats {
  pages: number; window: { since: string; until: string } | null;
  campaigns: { inserted: number; updated: number }; metrics: { inserted: number; updated: number; skipped_manual: number };
  fx: { from: string; to: string; rate: number } | null; skipped_invalid: number; failures: { external_id: string; error: string }[];
}
export interface MetaSyncResult { status: 'success' | 'partial' | 'error' | 'locked'; done: boolean; stats: MetaSyncStats; error?: string; needsAttention?: boolean; runId?: string }
export interface MetaSyncDeps {
  admin: SupabaseClient; now: () => Date;
  getClient: (i: IntegrationRow) => Promise<{ client: MetaClient; token: string; expiresAt: string | null }>;
}
export interface MetaSyncOptions { mode: 'incremental' | 'full'; trigger: 'connect' | 'manual' | 'full' | 'cron'; budgetMs: number; maxPages?: number }
const emptyStats = (): MetaSyncStats => ({ pages: 0, window: null, campaigns: { inserted: 0, updated: 0 }, metrics: { inserted: 0, updated: 0, skipped_manual: 0 }, fx: null, skipped_invalid: 0, failures: [] });
class PauseSignal extends Error {}

export async function runMetaSync(deps: MetaSyncDeps, integrationId: string, opts: MetaSyncOptions): Promise<MetaSyncResult> {
  const { admin } = deps;
  const stats = emptyStats();
  const started = deps.now();
  const deadline = started.getTime() + opts.budgetMs;
  const maxPages = opts.maxPages ?? 60;

  const { data: row, error: e0 } = await admin.from('integrations').select('id,user_id,project_id,provider,display_name,external_account_id,status,config,sync_state,last_sync_at').eq('id', integrationId).maybeSingle();
  if (e0) return { status: 'error', done: true, stats, error: 'Could not load the integration' };
  if (!row) return { status: 'error', done: true, stats, error: 'Integration not found' };
  const integ = row as IntegrationRow;
  if (integ.provider !== 'meta_ads') return { status: 'error', done: true, stats, error: 'This is not a Meta Ads integration' };
  if (integ.status === 'disconnected') return { status: 'error', done: true, stats, error: 'This integration is disconnected. Reconnect it to sync.' };
  const { data: project } = await admin.from('projects').select('currency,timezone').eq('id', integ.project_id).maybeSingle();
  if (!project) return { status: 'error', done: true, stats, error: 'Project not found' };

  const { data: locked } = await admin.rpc('try_lock_integration', { p_id: integ.id, p_seconds: Math.ceil(opts.budgetMs / 1000) + 90 });
  if (!locked) return { status: 'locked', done: false, stats, error: 'A sync is already running for this integration.' };
  const { data: run } = await admin.from('sync_runs').insert({ integration_id: integ.id, user_id: integ.user_id, project_id: integ.project_id, trigger: opts.trigger, status: 'running' }).select('id').single();

  const config = resolveMetaConfig(integ.config);
  let state: MetaSyncState = { ...((integ.sync_state ?? {}) as MetaSyncState) };
  let result: MetaSyncResult = { status: 'error', done: true, stats, runId: run?.id };
  let patch: Record<string, unknown> = {};
  const save = async (p: Record<string, unknown>) => { const { error } = await admin.from('integrations').update(p).eq('id', integ.id); if (error) throw new Error(`Could not save sync progress: ${error.message}`); };
  const upsert = async (campaigns: MappedCampaign[], insights: MappedInsight[]) => {
    const { data, error } = await admin.rpc('sync_upsert_meta', { p_integration_id: integ.id, p_campaigns: campaigns, p_insights: insights });
    if (error) throw new Error(`sync_upsert_meta failed: ${error.message}`);
    const r = data as { campaigns_inserted: number; campaigns_updated: number; metrics_inserted: number; metrics_updated: number; metrics_skipped_manual: number; failed: { external_id: string; error: string }[] };
    stats.campaigns.inserted += r.campaigns_inserted; stats.campaigns.updated += r.campaigns_updated;
    stats.metrics.inserted += r.metrics_inserted; stats.metrics.updated += r.metrics_updated; stats.metrics.skipped_manual += r.metrics_skipped_manual;
    for (const f of r.failed ?? []) if (stats.failures.length < 10) stats.failures.push(f);
  };

  try {
    const { client, token, expiresAt } = await deps.getClient(integ);
    if (expiresAt && new Date(expiresAt).getTime() <= started.getTime()) throw new MetaError('auth', 'The Meta sign-in has expired (they last about 60 days). Reconnect Meta Ads.');
    const account = await client.account(token, integ.external_account_id);
    // Money is converted only with a rate the user set. Without one, nothing is imported (a guessed rate would corrupt profit figures).
    let rate = 1;
    if (account.currency && account.currency !== project.currency) {
      if (!config.fx_rate) throw new MetaError('blocked', `This ad account bills in ${account.currency} but the project uses ${project.currency}. Set the conversion rate in Settings (1 ${account.currency} = how many ${project.currency}), then sync again.`);
      rate = config.fx_rate;
      stats.fx = { from: account.currency, to: project.currency, rate };
    }
    const tz = account.timezone ?? config.timezone_name ?? project.timezone;

    const resuming = (state.phase === 'campaigns' || state.phase === 'insights') && opts.mode !== 'full' && !!state.since && !!state.until;
    if (!resuming) {
      const days = opts.mode === 'full' || !state.history_loaded ? config.days_back : RESTATE_DAYS;
      const w = windowFor(dateInZone(started, tz), days);
      state = { ...state, phase: 'campaigns', run_started: started.toISOString(), since: w.since, until: w.until, campaigns_after: null, insights_after: null };
      await save({ sync_state: state });
    }
    stats.window = { since: state.since!, until: state.until! };
    let progressed = 0;
    const outOfTime = () => progressed > 0 && (deps.now().getTime() > deadline || stats.pages >= maxPages);

    if (state.phase === 'campaigns') {
      for (;;) {
        const page = await client.listCampaigns(token, integ.external_account_id, { after: state.campaigns_after });
        stats.pages++; progressed++;
        const items = page.data.map(mapCampaign).filter((x): x is MappedCampaign => x !== null);
        stats.skipped_invalid += page.data.length - items.length;
        if (items.length) await upsert(items, []);
        if (!page.next) break;
        state.campaigns_after = page.next; await save({ sync_state: state });
        if (outOfTime()) { result = { status: 'partial', done: false, stats, runId: run?.id }; throw new PauseSignal(); }
      }
      state.phase = 'insights'; state.campaigns_after = null; state.insights_after = null;
      await save({ sync_state: state });
    }

    if (state.phase === 'insights') {
      for (;;) {
        const page = await client.insights(token, integ.external_account_id, { since: state.since!, until: state.until!, after: state.insights_after });
        stats.pages++; progressed++;
        const items = page.data.map(mapInsight).filter((x): x is MappedInsight => x !== null).map((x) => convertInsight(x, rate));
        stats.skipped_invalid += page.data.length - items.length;
        for (let i = 0; i < items.length; i += 200) await upsert([], items.slice(i, i + 200));
        if (!page.next) break;
        state.insights_after = page.next; await save({ sync_state: state });
        if (outOfTime()) { result = { status: 'partial', done: false, stats, runId: run?.id }; throw new PauseSignal(); }
      }
    }

    state = { ...state, phase: 'idle', insights_after: null, campaigns_after: null, history_loaded: true, data_through: state.until };
    const warn = stats.failures.length > 0;
    patch = { sync_state: state, status: 'connected', last_sync_at: deps.now().toISOString(), last_sync_status: warn ? 'partial' : 'success',
      last_error: warn ? `${stats.failures.length} row(s) could not be imported. See the sync history.` : null,
      config: { ...((integ.config ?? {}) as object), currency: account.currency ?? config.currency, timezone_name: tz, ad_account_name: account.name } };
    result = { status: warn ? 'partial' : 'success', done: true, stats, runId: run?.id };
  } catch (e) {
    if (e instanceof PauseSignal) {
      patch = { sync_state: state, last_sync_status: 'partial', last_error: null };
    } else {
      const meta = e instanceof MetaError ? e : null;
      const needsAttention = !!meta?.needsAttention || e instanceof DecryptError;
      const message = meta || e instanceof DecryptError ? (e as Error).message : 'The sync failed unexpectedly. It will be retried automatically.';
      if (!meta && !(e instanceof DecryptError)) console.error('[meta-sync] unexpected error', integ.id, (e as Error).message);          // details stay in server logs, never credentials
      patch = { sync_state: state, last_sync_status: 'error', last_error: message, ...(needsAttention ? { status: 'needs_attention' } : {}) };
      result = { status: 'error', done: true, stats, error: message, needsAttention, runId: run?.id };
    }
  } finally {
    try { await admin.from('integrations').update({ ...patch, sync_lock_until: null }).eq('id', integ.id); } catch { /* the lock simply expires */ }
    if (run?.id) {
      try { await admin.from('sync_runs').update({ status: result.status === 'locked' ? 'error' : result.status, finished_at: deps.now().toISOString(), duration_ms: deps.now().getTime() - started.getTime(), stats, error: result.error ?? null }).eq('id', run.id); } catch { /* history is best effort */ }
    }
  }
  return result;
}
