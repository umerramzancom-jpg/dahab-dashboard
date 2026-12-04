// WooCommerce -> Andaza synchronisation. Resumable (checkpoint after every page), exclusive (one run per integration at a time),
// incremental (cursor with a safety overlap) and conservative (a failure never deletes or corrupts what was already imported).
import type { SupabaseClient } from '@supabase/supabase-js';
import { DecryptError } from './crypto.ts';
import { resolveWooConfig } from './config.ts';
import { WooError, type WooClient } from './woo-client.ts';
import { attachGlobalCosts, loadGlobals } from './global-costs-sync.ts';
import { mapOrder, mapProduct, mapVariation, type MappedOrder, type MappedProduct } from './woo-map.ts';

export interface IntegrationRow {
  id: string; user_id: string; project_id: string; provider: string; display_name: string; external_account_id: string;
  status: 'connected' | 'needs_attention' | 'disconnected'; config: unknown; sync_state: SyncState | null; last_sync_at: string | null;
}
export interface SyncState {
  phase?: 'products' | 'orders' | 'idle'; run_started?: string;
  products_page?: number; products_since?: string | null; products_full?: boolean;
  orders_page?: number; orders_since?: string | null; orders_created_after?: string | null;
  products_cursor?: string | null; orders_cursor?: string | null; unmapped?: string[];
}
export interface SyncStats {
  pages: number; products: { inserted: number; updated: number; deactivated: number }; variations: number;
  orders: { inserted: number; updated: number; failed: number; skipped_status: number; skipped_no_items: number; skipped_invalid: number; skipped_currency: number; catchup?: number };
  customers?: { linked: number; created: number; ambiguous: number; skipped: number; error?: string };
  failures: { external_id: string; error: string }[]; unmapped: string[];
}
/** Called with orders the webhook never delivered (first seen by a sync, placed in the last 48 hours), so they get the same order emails, WhatsApp and confirmation as a live order. */
export type MissedOrdersHook = (projectId: string, orders: Record<string, unknown>[], currency: string) => Promise<void>;
export interface SyncDeps { admin: SupabaseClient; getWoo: (i: IntegrationRow) => Promise<WooClient>; now: () => Date; onMissedOrders?: MissedOrdersHook }
export const MISSED_WINDOW_MS = 48 * 3_600_000, MISSED_MAX_PER_RUN = 10;
export interface SyncOptions { mode: 'incremental' | 'full'; trigger: 'connect' | 'manual' | 'full' | 'cron'; budgetMs: number; maxPages?: number }
export interface SyncResult { status: 'success' | 'partial' | 'error' | 'locked'; done: boolean; stats: SyncStats; error?: string; needsAttention?: boolean; runId?: string }

const OVERLAP_MS = 10 * 60 * 1000;                                           // re-read the last 10 minutes each time: late edits and clock skew never lose an order
const wooTime = (d: Date) => d.toISOString().slice(0, 19);                   // WooCommerce expects YYYY-MM-DDTHH:MM:SS (GMT)
const emptyStats = (): SyncStats => ({ pages: 0, products: { inserted: 0, updated: 0, deactivated: 0 }, variations: 0,
  orders: { inserted: 0, updated: 0, failed: 0, skipped_status: 0, skipped_no_items: 0, skipped_invalid: 0, skipped_currency: 0 }, failures: [], unmapped: [] });
const fail = (msg: string) => new Error(msg);

export async function runSync(deps: SyncDeps, integrationId: string, opts: SyncOptions): Promise<SyncResult> {
  const { admin } = deps;
  const stats = emptyStats();
  const started = deps.now();
  const deadline = started.getTime() + opts.budgetMs;
  const maxPages = opts.maxPages ?? 60;

  const { data: row, error: e0 } = await admin.from('integrations').select('id,user_id,project_id,provider,display_name,external_account_id,status,config,sync_state,last_sync_at').eq('id', integrationId).maybeSingle();
  if (e0) return { status: 'error', done: true, stats, error: 'Could not load the integration' };
  if (!row) return { status: 'error', done: true, stats, error: 'Integration not found' };
  const integ = row as IntegrationRow;
  if (integ.status === 'disconnected') return { status: 'error', done: true, stats, error: 'This integration is disconnected. Reconnect it to sync.' };
  const { data: project } = await admin.from('projects').select('currency,timezone').eq('id', integ.project_id).maybeSingle();
  if (!project) return { status: 'error', done: true, stats, error: 'Project not found' };

  const { data: locked } = await admin.rpc('try_lock_integration', { p_id: integ.id, p_seconds: Math.ceil(opts.budgetMs / 1000) + 90 });
  if (!locked) return { status: 'locked', done: false, stats, error: 'A sync is already running for this integration.' };

  const { data: run } = await admin.from('sync_runs').insert({ integration_id: integ.id, user_id: integ.user_id, project_id: integ.project_id, trigger: opts.trigger, status: 'running' }).select('id').single();
  const config = resolveWooConfig(integ.config);
  let state: SyncState = { ...(integ.sync_state ?? {}) };
  let result: SyncResult = { status: 'error', done: true, stats, runId: run?.id };
  let integrationPatch: Record<string, unknown> = {};

  const save = async (patch: Record<string, unknown>) => {
    const { error } = await admin.from('integrations').update(patch).eq('id', integ.id);
    if (error) throw fail(`Could not save sync progress: ${error.message}`);
  };
  const rpc = async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await admin.rpc(name, args);
    if (error) throw fail(`${name} failed: ${error.message}`);
    return data as T;
  };

  try {
    const woo = await deps.getWoo(integ);
    // never import into a project whose currency differs from the store's: amounts are not converted
    const storeCurrency = await woo.getCurrency();
    if (storeCurrency && storeCurrency !== project.currency) {
      throw new WooError('blocked', `The store now reports ${storeCurrency} but this project uses ${project.currency}. Amounts are never converted, so syncing was stopped. Change the store back, or create a new project in ${storeCurrency}.`);
    }

    // ---- start a new cycle, or resume the one that was interrupted
    const resuming = (state.phase === 'products' || state.phase === 'orders') && opts.mode !== 'full';
    if (!resuming) {
      const full = opts.mode === 'full';
      state = {
        phase: 'products', run_started: started.toISOString(), products_page: 1, orders_page: 1,
        products_since: full ? null : state.products_cursor ?? null, products_full: full || !state.products_cursor,
        orders_since: full ? null : state.orders_cursor ?? null,
        orders_created_after: config.orders_since_days ? wooTime(new Date(started.getTime() - config.orders_since_days * 86_400_000)) : null,
        products_cursor: state.products_cursor ?? null, orders_cursor: state.orders_cursor ?? null, unmapped: [],
      };
      await save({ sync_state: state });
    }
    const cycleStart = new Date(state.run_started ?? started.toISOString());
    // A run may only pause after it has processed at least one NEW page. (The page re-read as an overlap when resuming does not count,
    // otherwise a small budget could re-read the same page forever.)
    let progressed = 0;
    const outOfTime = () => progressed > 0 && (deps.now().getTime() > deadline || stats.pages >= maxPages);

    // ---- phase 1: products (and the variations of variable products)
    if (state.phase === 'products') {
      let page = Math.max(1, state.products_page ?? 1);
      for (;;) {
        const res = await woo.listProducts({ page, modifiedAfter: state.products_since ?? undefined });
        stats.pages++; progressed++;
        const items: MappedProduct[] = [];
        for (const raw of res.data as Record<string, unknown>[]) {
          if (raw && raw.type === 'variable' && Array.isArray(raw.variations) && raw.variations.length > 0) {
            for (let vp = 1; vp <= 30; vp++) {
              const vr = await woo.listVariations(Number(raw.id), { page: vp });
              for (const v of vr.data as Record<string, unknown>[]) { const m = mapVariation(raw, v); if (m) { items.push(m); stats.variations++; } }
              if (vr.data.length < 100) break;
            }
          } else { const m = mapProduct(raw); if (m) items.push(m); }
        }
        for (let i = 0; i < items.length; i += 100) {
          const r = await rpc<{ inserted: number; updated: number }>('sync_upsert_products', { p_integration_id: integ.id, p_items: items.slice(i, i + 100) });
          stats.products.inserted += r.inserted; stats.products.updated += r.updated;
        }
        const last = res.totalPages !== null ? page >= res.totalPages : res.data.length < 100;
        if (last || res.data.length === 0) break;
        page++;
        state.products_page = page; await save({ sync_state: state });                    // checkpoint
        if (outOfTime()) { result = { status: 'partial', done: false, stats, runId: run?.id }; throw new PauseSignal(); }
      }
      if (state.products_full) stats.products.deactivated = await rpc<number>('sync_finish_products', { p_integration_id: integ.id, p_started: cycleStart.toISOString() });
      state.products_cursor = wooTime(new Date(cycleStart.getTime() - OVERLAP_MS));
      state.phase = 'orders'; state.orders_page = 1;
      await save({ sync_state: state });
    }

    // ---- phase 2: orders
    if (state.phase === 'orders') {
      const globals = await loadGlobals(admin, integ.project_id);
      const resumePage = resuming && state.phase === 'orders' ? Math.max(1, state.orders_page ?? 1) : 1;
      let page = resumePage > 1 ? resumePage - 1 : 1;                                       // one page of overlap when resuming: pagination can shift while orders change
      const unmapped = new Set(state.unmapped ?? []); let missedDone = 0;
      for (;;) {
        const res = await woo.listOrders({ page, modifiedAfter: state.orders_since ?? undefined, createdAfter: state.orders_created_after ?? undefined });
        stats.pages++; if (page >= resumePage) progressed++;
        const batch: MappedOrder[] = [], rawOf = new Map<string, Record<string, unknown>>();
        for (const raw of res.data as Record<string, unknown>[]) {
          const cur = typeof raw?.currency === 'string' ? raw.currency.toUpperCase() : null;
          if (cur && cur !== project.currency) { stats.orders.skipped_currency++; continue; }
          const m = mapOrder(raw, { timezone: project.timezone, config });
          if (m.unmappedStatus) unmapped.add(m.unmappedStatus);
          if (!m.order) { if (m.skip === 'skipped_status') stats.orders.skipped_status++; else if (m.skip === 'no_items') stats.orders.skipped_no_items++; else stats.orders.skipped_invalid++; continue; }
          batch.push(m.order); rawOf.set(m.order.external_id, raw);
        }
        // Which of these has the webhook not delivered? (not saved yet). Only used when a previous sync already ran, so connecting a store never messages anyone about old orders.
        let fresh: string[] = [];
        if (deps.onMissedOrders && integ.last_sync_at && batch.length) {
          const { data: have } = await admin.from('orders').select('external_id').eq('project_id', integ.project_id).in('external_id', batch.map((o) => o.external_id));
          const seen = new Set(((have ?? []) as { external_id: string }[]).map((r) => r.external_id));
          fresh = batch.map((o) => o.external_id).filter((id) => !seen.has(id));
        }
        await attachGlobalCosts(admin, integ.id, batch, globals);
        const crmRows = batch.filter((o) => o.customer).map((o) => ({ order_external_id: o.external_id, ...o.customer }));
        for (let i = 0; i < batch.length; i += 50) {
          const r = await rpc<{ inserted: number; updated: number; failed: { external_id: string; error: string }[] }>('sync_upsert_orders', { p_integration_id: integ.id, p_orders: batch.slice(i, i + 50) });
          stats.orders.inserted += r.inserted; stats.orders.updated += r.updated; stats.orders.failed += r.failed.length;
          for (const f of r.failed) if (stats.failures.length < 10) stats.failures.push(f);
        }
        // Link orders to customers. The orders are already saved: a CRM problem is reported in the stats and never fails the import.
        for (let i = 0; i < crmRows.length; i += 50) {
          const c = stats.customers ?? (stats.customers = { linked: 0, created: 0, ambiguous: 0, skipped: 0 });
          const { data, error } = await admin.rpc('crm_link_orders', { p_integration_id: integ.id, p_rows: crmRows.slice(i, i + 50) });
          if (error) { c.error = /does not exist|schema cache|PGRST202/i.test(error.message) ? 'Run migration 0012 to enable customers' : error.message.slice(0, 120); break; }
          const r = data as { linked: number; created: number; ambiguous: number; skipped: number };
          c.linked += r.linked; c.created += r.created; c.ambiguous += r.ambiguous; c.skipped += r.skipped;
        }
        if (deps.onMissedOrders && fresh.length && missedDone < MISSED_MAX_PER_RUN) {
          const recent = fresh.map((id) => rawOf.get(id)!).filter((o) => { const t = Date.parse(String(o.date_created_gmt ?? '') + 'Z'); return Number.isFinite(t) && deps.now().getTime() - t <= MISSED_WINDOW_MS; }).slice(0, MISSED_MAX_PER_RUN - missedDone);
          if (recent.length) { missedDone += recent.length; stats.orders.catchup = (stats.orders.catchup ?? 0) + recent.length; try { await deps.onMissedOrders(integ.project_id, recent, project.currency as string); } catch (e) { console.error('[sync] missed-order hook failed:', (e as Error).message); } }
        }
        const last = res.totalPages !== null ? page >= res.totalPages : res.data.length < 100;
        if (last || res.data.length === 0) break;
        page++;
        state.orders_page = page; state.unmapped = [...unmapped].slice(0, 20); await save({ sync_state: state });
        if (outOfTime()) { result = { status: 'partial', done: false, stats, runId: run?.id }; throw new PauseSignal(); }
      }
      state.orders_cursor = wooTime(new Date(cycleStart.getTime() - OVERLAP_MS));
      state.unmapped = [...unmapped].slice(0, 20); stats.unmapped = state.unmapped;
    }

    state.phase = 'idle';
    const warn = stats.orders.failed > 0;
    integrationPatch = { sync_state: state, status: 'connected', last_sync_at: deps.now().toISOString(), last_sync_status: warn ? 'partial' : 'success', last_error: warn ? `${stats.orders.failed} order(s) could not be imported. See the sync history.` : null };
    result = { status: warn ? 'partial' : 'success', done: true, stats, runId: run?.id };
  } catch (e) {
    if (e instanceof PauseSignal) {
      integrationPatch = { sync_state: state, last_sync_status: 'partial', last_error: null };
    } else {
      const woo = e instanceof WooError ? e : null;
      const needsAttention = !!woo?.needsAttention || e instanceof DecryptError;
      const message = e instanceof DecryptError || woo ? (e as Error).message : 'The sync failed unexpectedly. It will be retried automatically.';
      if (!woo && !(e instanceof DecryptError)) console.error('[sync] unexpected error', integ.id, (e as Error).message);          // details stay in server logs, never credentials
      integrationPatch = { sync_state: state, last_sync_status: 'error', last_error: message, ...(needsAttention ? { status: 'needs_attention' } : {}) };
      result = { status: 'error', done: true, stats, error: message, needsAttention, runId: run?.id };
    }
  } finally {
    try { await admin.from('integrations').update({ ...integrationPatch, sync_lock_until: null }).eq('id', integ.id); } catch { /* the lock simply expires */ }
    if (run?.id) {
      try { await admin.from('sync_runs').update({ status: result.status === 'locked' ? 'error' : result.status, finished_at: deps.now().toISOString(), duration_ms: deps.now().getTime() - started.getTime(), stats, error: result.error ?? null }).eq('id', run.id); } catch { /* history is best effort */ }
    }
  }
  return result;
}
class PauseSignal extends Error {}
