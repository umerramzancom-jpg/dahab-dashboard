'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, History, KeyRound, Link2Off, Megaphone, RefreshCw, Settings2, Store } from 'lucide-react';
import { DEFAULT_STATUS_MAP, resolveWooConfig, type StatusRule } from '@/lib/integrations/config';
import { PROVIDER_TEXT, STATUS_TEXT, formatWhen, tokenState, type IntegrationView, type RunView } from '@/lib/integrations/view';
import { resolveMetaConfig } from '@/lib/integrations/meta-config';
import type { SyncResult } from '@/lib/integrations/sync-engine';
import type { MetaSyncResult } from '@/lib/integrations/meta-sync';
import { ORDER_STATUSES } from '@/lib/orders';
import { fmtNum } from '@/lib/money';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { Result } from '@/components/toast';
import { useConfirm } from '@/components/confirm';

type AnySync = SyncResult | MetaSyncResult;
interface Props { projectId: string; currency: string; timezone: string; ready: boolean; missing: string[]; cronConfigured: boolean; metaConfigured: boolean; metaSession?: string; metaError?: string; integrations: IntegrationView[]; runs: RunView[]; error: string | null }
class ApiError extends Error { code?: string; constructor(m: string, code?: string) { super(m); this.code = code; } }
async function api<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(j.error ?? 'The request failed', j.code);
  return j as T;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sel = 'h-9 rounded-md border border-champagne bg-cream px-2 text-sm';

/** Runs sync requests until the sync is complete (each request works for ~40s and reports progress). */
async function syncLoop(id: string, mode: 'incremental' | 'full', progress: (t: string) => void): Promise<AnySync> {
  let totals = { orders: 0, products: 0, days: 0, campaigns: 0 }, locked = 0, last: AnySync | null = null;
  for (let i = 0; i < 80; i++) {
    const r = await api<AnySync>(`/api/integrations/${id}/sync`, { mode: i === 0 ? mode : 'incremental' });   // later calls resume the paused run
    last = r;
    if (r.status === 'locked') { if (++locked > 5) return r; progress('Another sync is already running… waiting'); await sleep(3000); continue; }
    const w = r.stats as Partial<SyncResult['stats']>, m = r.stats as Partial<MetaSyncResult['stats']>;
    totals = { orders: totals.orders + (w.orders?.inserted ?? 0) + (w.orders?.updated ?? 0), products: totals.products + (w.products?.inserted ?? 0) + (w.products?.updated ?? 0),
      days: totals.days + (m.metrics?.inserted ?? 0) + (m.metrics?.updated ?? 0), campaigns: totals.campaigns + (m.campaigns?.inserted ?? 0) + (m.campaigns?.updated ?? 0) };
    progress(m.metrics ? `Syncing… ${totals.campaigns} campaigns and ${totals.days} daily rows processed so far` : `Syncing… ${totals.products} products and ${totals.orders} orders processed so far`);
    if (r.done) return r;
  }
  return last!;
}
const summary = (r: AnySync) => {
  const m = r.stats as Partial<MetaSyncResult['stats']>;
  if (m.metrics) {
    const parts = [`${m.campaigns?.inserted ?? 0} new campaigns`, `${m.metrics.inserted} new daily rows`, `${m.metrics.updated} updated`];
    if (m.metrics.skipped_manual) parts.push(`${m.metrics.skipped_manual} kept as you entered them`);
    if (m.failures?.length) parts.push(`${m.failures.length} failed`);
    return parts.join(', ');
  }
  const w = r.stats as Partial<SyncResult['stats']>, o = w.orders;
  const parts = [`${w.products?.inserted ?? 0} new products`, `${o?.inserted ?? 0} new orders`, `${o?.updated ?? 0} orders updated`];
  const skipped = (o?.skipped_currency ?? 0) + (o?.skipped_status ?? 0) + (o?.skipped_no_items ?? 0) + (o?.skipped_invalid ?? 0);
  if (skipped) parts.push(`${skipped} skipped`);
  if (o?.failed) parts.push(`${o.failed} failed`);
  return parts.join(', ');
};

export function IntegrationsClient(p: Props) {
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div><h1 className="font-serif text-2xl text-brown">Integrations</h1>
        <p className="text-sm text-charcoal/70">Connect this project&apos;s store so products and orders import automatically. Each project has its own connections, in this project&apos;s currency (<strong>{p.currency}</strong>).</p></div>
      {p.error && <Notice kind="error">{p.error}</Notice>}
      {!p.ready && <Notice kind="error">Integrations are not set up on this server yet. The administrator needs to set: {p.missing.join(', ')}. See docs/DEPLOYMENT.md, &quot;Integrations setup&quot;.</Notice>}
      {p.ready && !p.cronConfigured && <Notice kind="ok">Automatic scheduled sync is off because the server cron secret is not configured. You can still sync manually with &quot;Sync now&quot;.</Notice>}

      {p.integrations.map((i) => <IntegrationCard key={i.id} projectId={p.projectId} i={i} runs={p.runs.filter((r) => r.integration_id === i.id)} timezone={p.timezone} currency={p.currency} />)}
      <AddWoo projectId={p.projectId} currency={p.currency} disabled={!p.ready || !!p.error} />

      <AddMeta projectId={p.projectId} currency={p.currency} configured={p.metaConfigured} ready={p.ready && !p.error} sessionId={p.metaSession} errorCode={p.metaError} />
    </div>
  );
}

function StatusBadge({ s }: { s: IntegrationView['status'] }) {
  const tone = s === 'connected' ? 'bg-green-100 text-green-900' : s === 'needs_attention' ? 'bg-amber-100 text-amber-900' : 'bg-champagne/60 text-charcoal';
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{STATUS_TEXT[s]}</span>;
}

function IntegrationCard({ projectId, i, runs, timezone, currency }: { projectId: string; i: IntegrationView; runs: RunView[]; timezone: string; currency: string }) {
  const ask = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [open, setOpen] = useState<'settings' | 'history' | 'keys' | null>(null);
  const disconnected = i.status === 'disconnected';
  const paused = ['products', 'orders', 'campaigns', 'insights'].includes(i.sync_state?.phase ?? '');
  const unmapped = i.sync_state?.unmapped ?? [];
  const meta = i.provider === 'meta_ads';
  const mcfg = meta ? resolveMetaConfig(i.config) : null;
  const tok = meta ? tokenState(mcfg?.token_expires_at) : null;
  const metaPaused = meta && ['campaigns', 'insights'].includes(i.sync_state?.phase ?? '');

  const run = async (mode: 'incremental' | 'full') => {
    if (mode === 'full' && !(await ask(meta ? `Run a full resync? It re-reads the last ${mcfg?.days_back} days of campaign results from Meta. Refunds, cancellations and RTO counts you entered stay as they are.` : 'Run a full resync? It re-reads the whole catalogue and your order history from the store. Costs you entered stay as they are.'))) return;
    setBusy(true); setMsg(null); setProgress('Starting…');
    try {
      const r = await syncLoop(i.id, mode, setProgress);
      setMsg(r.status === 'error' ? { kind: 'error', text: r.error ?? 'The sync failed.' } : r.status === 'locked' ? { kind: 'error', text: 'Another sync is still running. Try again in a minute.' } : { kind: 'ok', text: `${r.done ? 'Sync complete' : 'Sync paused'}: ${summary(r)}.` });
    } catch (e) { setMsg({ kind: 'error', text: (e as Error).message }); }
    setProgress(null); setBusy(false); router.refresh();
  };
  const disconnect = async () => {
    if (!(await ask(`Disconnect ${i.display_name}? Syncing stops and ${meta ? 'the stored Meta sign-in is' : 'the stored API keys are'} deleted. Everything already imported stays in this project.`))) return;
    setBusy(true); setMsg(null);
    try { await api(`/api/integrations/${i.id}/disconnect`, {}); setOpen(null); } catch (e) { setMsg({ kind: 'error', text: (e as Error).message }); }
    setBusy(false); router.refresh();
  };

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 font-medium">{meta ? <Megaphone size={16} /> : <Store size={16} />}{i.display_name}<StatusBadge s={i.status} /></h2>
          <p className="text-xs text-charcoal/60">{PROVIDER_TEXT[i.provider]} · {i.external_account_id}{meta && mcfg?.currency ? ` · ${mcfg.currency}` : ''}</p>
        </div>
        <div className="text-right text-xs text-charcoal/70">
          <p>Last sync: <strong>{formatWhen(i.last_sync_at, timezone)}</strong>{i.last_sync_status === 'success' && <CheckCircle2 size={12} className="ml-1 inline text-green-700" />}</p>
          <p>{meta ? `${fmtNum(i.campaigns, 0)} campaigns · ${fmtNum(i.metricDays, 0)} daily rows imported` : `${fmtNum(i.products, 0)} products · ${fmtNum(i.orders, 0)} orders imported`}</p>
        </div>
      </div>
      {i.last_error && <Notice kind="error">{i.last_error}</Notice>}
      {meta && tok && tok.state === 'expired' && !disconnected && <Notice kind="error">The Meta sign-in expired. Meta sign-ins last about 60 days. Use &quot;Reconnect with Meta&quot; to continue syncing.</Notice>}
      {meta && tok && tok.state === 'soon' && !disconnected && <Notice kind="ok">The Meta sign-in expires in {tok.days} day{tok.days === 1 ? '' : 's'}. Reconnect with Meta before then so syncing does not stop.</Notice>}
      {meta && mcfg?.currency && mcfg.currency !== currency && !disconnected && (mcfg.fx_rate
        ? <p className="text-xs text-charcoal/70">Converted from {mcfg.currency} to {currency} at <strong>1 {mcfg.currency} = {mcfg.fx_rate} {currency}</strong> (your rate). Change it in Settings; the new rate is applied to all imported history on the next sync.</p>
        : <Notice kind="error">This ad account bills in {mcfg.currency} but the project uses {currency}. Open Settings and enter the conversion rate (1 {mcfg.currency} = how many {currency}), then sync.</Notice>)}
      {meta && i.last_sync_status && !disconnected && <p className="text-xs text-charcoal/60">Figures are Meta-attributed (Meta&apos;s own attribution window), by day in the ad account&apos;s time zone{mcfg?.timezone_name ? ` (${mcfg.timezone_name})` : ''}. The last 28 days are refreshed every sync because Meta restates recent days.</p>}
      {unmapped.length > 0 && <Notice kind="ok">The store uses order statuses Andaza does not know yet ({unmapped.join(', ')}). They are imported as &quot;confirmed, unpaid&quot; (never as a sale). Map them in Settings so profit is right.</Notice>}
      {(paused || metaPaused) && !busy && !disconnected && <Notice kind="ok">A previous sync was paused part-way. Press Sync now to continue it.</Notice>}
      {progress && <Notice kind="ok">{progress}</Notice>}
      <Result msg={msg} />

      <div className="flex flex-wrap gap-2">
        {!disconnected && <Button loading={busy} onClick={() => run('incremental')}><RefreshCw size={16} className={busy ? 'animate-spin' : ''} />{busy ? 'Syncing…' : paused ? 'Continue sync' : 'Sync now'}</Button>}
        {!disconnected && <Button variant="outline" loading={busy} onClick={() => run('full')}>Full resync</Button>}
        {!meta && (disconnected || i.status === 'needs_attention') && <Button variant={disconnected ? 'primary' : 'outline'} loading={busy} onClick={() => setOpen(open === 'keys' ? null : 'keys')}><KeyRound size={16} />{disconnected ? 'Reconnect' : 'Update API keys'}</Button>}
        {meta && (disconnected || i.status === 'needs_attention' || tok?.state === 'expired' || tok?.state === 'soon') && <a href={`/api/integrations/meta/start?projectId=${encodeURIComponent(projectId)}${disconnected ? '' : `&integrationId=${encodeURIComponent(i.id)}`}`} className="inline-flex h-10 items-center gap-2 rounded-md border border-brown px-4 text-sm font-medium text-brown hover:bg-champagne/40"><KeyRound size={16} />{disconnected ? 'Reconnect' : 'Reconnect with Meta'}</a>}
        <Button variant="outline" loading={busy} onClick={() => setOpen(open === 'settings' ? null : 'settings')}><Settings2 size={16} />Settings</Button>
        <Button variant="outline" onClick={() => setOpen(open === 'history' ? null : 'history')}><History size={16} />History</Button>
        {!disconnected && <Button variant="ghost" loading={busy} onClick={disconnect}><Link2Off size={16} />Disconnect</Button>}
      </div>
      {disconnected && <p className="text-xs text-charcoal/60">Disconnected {formatWhen(i.disconnected_at, timezone)}. {meta ? 'Imported campaigns and results are kept. Reconnect to resume (you may choose the same ad account again).' : 'Imported products and orders are kept. Reconnect with API keys for the same store to resume.'}</p>}

      {open === 'keys' && <KeyForm id={i.id} onDone={() => { setOpen(null); router.refresh(); }} />}
      {open === 'settings' && (meta ? <MetaSettingsPanel i={i} projectCurrency={currency} onSaved={() => router.refresh()} /> : <SettingsPanel i={i} currency={currency} onSaved={() => router.refresh()} />)}
      {open === 'history' && <History_ runs={runs} timezone={timezone} />}
    </Card>
  );
}

function KeyForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [key, setKey] = useState(''); const [secret, setSecret] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await api(`/api/integrations/${id}/reconnect`, { key, secret }); setKey(''); setSecret(''); onDone(); } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  return (
    <div className="space-y-2 rounded-md border border-champagne p-3">
      <p className="text-sm">Enter new WooCommerce API keys for this same store (WooCommerce, Settings, Advanced, REST API, Add key, permission <strong>Read</strong>).</p>
      {err && <Notice kind="error">{err}</Notice>}
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Consumer key"><Input value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} /></Field>
        <Field label="Consumer secret"><Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" spellCheck={false} /></Field>
      </div>
      <Button loading={busy} disabled={!key.trim() || !secret.trim()} onClick={go}>{busy ? 'Checking…' : 'Save keys and reconnect'}</Button>
    </div>
  );
}

function SettingsPanel({ i, currency, onSaved }: { i: IntegrationView; currency: string; onSaved: () => void }) {
  const cfg = resolveWooConfig(i.config);
  const [name, setName] = useState(i.display_name);
  const [since, setSince] = useState<string>(cfg.orders_since_days === null ? 'all' : String(cfg.orders_since_days));
  const [every, setEvery] = useState(String(cfg.sync_interval_hours));
  const [costs, setCosts] = useState({ delivery: cfg.default_costs.delivery?.toString() ?? '', cod_fee: cfg.default_costs.cod_fee?.toString() ?? '', rto: cfg.default_costs.rto?.toString() ?? '', return_shipping: cfg.default_costs.return_shipping?.toString() ?? '' });
  const initial: Record<string, StatusRule> = { ...DEFAULT_STATUS_MAP, ...cfg.status_map };
  for (const u of i.sync_state?.unmapped ?? []) if (!initial[u]) initial[u] = { status: 'confirmed', payment: 'unpaid' };
  const [map, setMap] = useState<Record<string, StatusRule>>(initial);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const save = async () => {
    setMsg(null);
    const dc: Record<string, number> = {};
    for (const [k, v] of Object.entries(costs)) { if (v.trim() === '') continue; const n = Number(v); if (!Number.isFinite(n) || n < 0) return setMsg({ kind: 'error', text: `Enter a number of 0 or more for ${k.replace('_', ' ')}, or leave it blank.` }); dc[k] = n; }
    const status_map: Record<string, StatusRule> = {};
    for (const [k, v] of Object.entries(map)) { const d = DEFAULT_STATUS_MAP[k]; if (!d || d.status !== v.status || d.payment !== v.payment) status_map[k] = v; }
    setBusy(true);
    try {
      await api(`/api/integrations/${i.id}/settings`, { displayName: name, config: { orders_since_days: since === 'all' ? null : Number(since), sync_interval_hours: Number(every), default_costs: dc, status_map } });
      setMsg({ kind: 'ok', text: 'Settings saved. Status mapping, default costs and history range apply from the next Full resync; new and changed orders use them straight away.' }); onSaved();
    } catch (e) { setMsg({ kind: 'error', text: (e as Error).message }); }
    setBusy(false);
  };
  const addCustom = () => { const k = custom.trim().toLowerCase().replace(/^wc-/, ''); if (!/^[a-z0-9_-]{1,40}$/.test(k)) return setMsg({ kind: 'error', text: 'Status names use lowercase letters, numbers, dashes and underscores (as shown in WooCommerce).' }); setMap({ ...map, [k]: map[k] ?? { status: 'confirmed', payment: 'unpaid' } }); setCustom(''); };

  return (
    <div className="space-y-4 rounded-md border border-champagne p-3">
      <Result msg={msg} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Import orders from"><select className={`${sel} w-full`} value={since} onChange={(e) => setSince(e.target.value)}>{[['30', 'the last 30 days'], ['90', 'the last 90 days'], ['180', 'the last 6 months'], ['365', 'the last year'], ['1095', 'the last 3 years'], ['all', 'all history']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Scheduled sync every"><select className={`${sel} w-full`} value={every} onChange={(e) => setEvery(e.target.value)}>{[['6', '6 hours'], ['12', '12 hours'], ['24', 'day'], ['48', '2 days'], ['168', 'week']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      </div>
      <div>
        <h3 className="text-sm font-medium">Default costs per order ({currency})</h3>
        <p className="mb-2 text-xs text-charcoal/70">WooCommerce does not know what delivery or returns cost you. Enter typical amounts and they are applied to imported orders by status (delivery on shipped/delivered/returned/RTO, COD fee on delivered COD orders, RTO and return costs on those orders). Leave blank for none. Costs you type on a single order always win.</p>
        <div className="grid gap-2 sm:grid-cols-4">
          {([['delivery', 'Delivery'], ['cod_fee', 'COD fee'], ['rto', 'RTO cost'], ['return_shipping', 'Return shipping']] as const).map(([k, l]) => <Field key={k} label={l}><Input inputMode="decimal" value={costs[k]} onChange={(e) => setCosts({ ...costs, [k]: e.target.value })} placeholder="none" /></Field>)}
        </div>
      </div>
      <div>
        <h3 className="text-sm font-medium">Order status mapping</h3>
        <p className="mb-2 text-xs text-charcoal/70">Only <strong>delivered + collected</strong> orders count as sales. &quot;Auto&quot; payment means collected when the store recorded a payment and it is not cash on delivery. Stores with custom statuses (for example shipped, RTO or returned) should map them here.</p>
        <div className="space-y-1">
          {Object.entries(map).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => (
            <div key={k} className="grid grid-cols-[8rem_1fr_1fr] items-center gap-2 text-sm">
              <code className="truncate text-xs">{k}{(i.sync_state?.unmapped ?? []).includes(k) && <span className="ml-1 text-amber-800">new</span>}</code>
              <select aria-label={`${k} status`} className={sel} value={v.status} onChange={(e) => setMap({ ...map, [k]: { ...v, status: e.target.value as StatusRule['status'] } })}>{ORDER_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
              <select aria-label={`${k} payment`} className={sel} value={v.payment} onChange={(e) => setMap({ ...map, [k]: { ...v, payment: e.target.value as StatusRule['payment'] } })}>{['unpaid', 'collected', 'refunded', 'partially_refunded', 'auto'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>
            </div>))}
        </div>
        <div className="mt-2 flex gap-2"><Input className="max-w-xs" placeholder="Add a custom status, e.g. out-for-delivery" value={custom} onChange={(e) => setCustom(e.target.value)} /><Button variant="outline" onClick={addCustom}>Add</Button></div>
      </div>
      <Button loading={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</Button>
    </div>
  );
}

function History_({ runs, timezone }: { runs: RunView[]; timezone: string }) {
  if (runs.length === 0) return <p className="text-sm text-charcoal/60">No syncs yet.</p>;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm">
      <thead className="border-b border-champagne text-left text-xs uppercase text-brown"><tr>{['When', 'Type', 'Result', 'Imported', 'Time'].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
      <tbody>{runs.slice(0, 10).map((r) => (
        <tr key={r.id} className="border-b border-champagne/60 last:border-0 align-top">
          <td className="p-2 whitespace-nowrap">{formatWhen(r.started_at, timezone)}</td><td className="p-2 capitalize">{r.trigger}</td>
          <td className="p-2"><span className={r.status === 'error' ? 'text-red-800' : r.status === 'partial' ? 'text-amber-800' : ''}>{r.status}</span>{r.error && <div className="text-xs text-red-800">{r.error}</div>}{((r.stats as { failures?: unknown[] } | null)?.failures?.length ?? 0) > 0 && <div className="text-xs text-amber-800">{(r.stats as { failures: { error: string }[] }).failures[0].error}</div>}</td>
          <td className="p-2 text-xs">{!r.stats ? '—' : (r.stats as { metrics?: { inserted?: number; updated?: number } }).metrics ? `${(r.stats as { campaigns?: { inserted?: number } }).campaigns?.inserted ?? 0} campaigns, ${(r.stats as { metrics: { inserted?: number } }).metrics.inserted ?? 0} new / ${(r.stats as { metrics: { updated?: number } }).metrics.updated ?? 0} updated daily rows` : `${(r.stats.products?.inserted ?? 0)} products, ${(r.stats.orders?.inserted ?? 0)} new / ${(r.stats.orders?.updated ?? 0)} updated orders`}</td>
          <td className="p-2 text-xs">{r.duration_ms !== null ? `${(r.duration_ms / 1000).toFixed(1)}s` : '—'}</td>
        </tr>))}</tbody></table></div>
  );
}

function AddWoo({ projectId, currency, disabled }: { projectId: string; currency: string; disabled: boolean }) {
  const router = useRouter();
  const [url, setUrl] = useState(''); const [key, setKey] = useState(''); const [secret, setSecret] = useState(''); const [name, setName] = useState('');
  const [busy, setBusy] = useState<'test' | 'connect' | null>(null);
  const [test, setTest] = useState<{ host: string; currency: string | null; currencyMatches: boolean; productCount: number | null; orderCount: number | null } | null>(null);
  const [err, setErr] = useState<string | null>(null); const [progress, setProgress] = useState<string | null>(null); const [done, setDone] = useState<string | null>(null);
  const body = { projectId, storeUrl: url, key, secret };
  const changed = () => { setTest(null); setErr(null); setDone(null); };

  const doTest = async () => {
    setBusy('test'); setErr(null); setTest(null); setDone(null);
    try { setTest(await api('/api/integrations/woocommerce/test', body)); } catch (e) { setErr((e as Error).message); }
    setBusy(null);
  };
  const connect = async () => {
    setBusy('connect'); setErr(null); setDone(null);
    try {
      const c = await api<{ id: string; displayName: string }>('/api/integrations/woocommerce/connect', { ...body, displayName: name });
      setKey(''); setSecret('');                                                         // the keys never stay in the page
      setProgress('Connected. Importing products and orders…');
      const r = await syncLoop(c.id, 'incremental', setProgress);
      setDone(r.status === 'error' ? `Connected, but the first sync stopped: ${r.error}` : `Connected. ${summary(r)}.`);
      setUrl(''); setName(''); setTest(null);
    } catch (e) { setErr((e as Error).message); }
    setProgress(null); setBusy(null); router.refresh();
  };

  return (
    <Card className="space-y-3">
      <h2 className="flex items-center gap-2 font-medium"><Store size={16} />Add a WooCommerce store</h2>
      <ol className="list-decimal space-y-1 pl-5 text-xs text-charcoal/70">
        <li>In WordPress open <strong>WooCommerce, Settings, Advanced, REST API</strong> and choose <strong>Add key</strong>.</li>
        <li>Set the permission to <strong>Read</strong> (Andaza never writes to your store), then copy the consumer key and secret.</li>
        <li>Your store must use <strong>HTTPS</strong>. Use the same address customers see, including <code>www</code> if it has it.</li>
      </ol>
      {err && <Notice kind="error">{err}</Notice>}
      {done && <Notice kind="ok">{done}</Notice>}
      {progress && <Notice kind="ok">{progress}</Notice>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Store URL"><Input value={url} onChange={(e) => { setUrl(e.target.value); changed(); }} placeholder="https://yourstore.com" inputMode="url" autoComplete="off" spellCheck={false} /></Field>
        <Field label="Name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Defaults to the store address" autoComplete="off" /></Field>
        <Field label="Consumer key"><Input value={key} onChange={(e) => { setKey(e.target.value); changed(); }} placeholder="ck_…" autoComplete="off" spellCheck={false} /></Field>
        <Field label="Consumer secret"><Input type="password" value={secret} onChange={(e) => { setSecret(e.target.value); changed(); }} placeholder="cs_…" autoComplete="new-password" spellCheck={false} /></Field>
      </div>
      {test && (
        <div className={`rounded-md border p-3 text-sm ${test.currencyMatches ? 'border-green-300 bg-green-50 text-green-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`} role="status">
          <p><strong>Connection works.</strong> {test.host} · {test.productCount ?? '?'} products · {test.orderCount ?? '?'} orders · store currency <strong>{test.currency ?? 'unknown'}</strong></p>
          {!test.currencyMatches && <p className="mt-1">This project uses <strong>{currency}</strong>{test.currency ? ` but the store sells in ${test.currency}` : ' and the store currency could not be read'}. Amounts are never converted, so it cannot be connected here. Create a project in {test.currency ?? 'the store currency'} for this store.</p>}
        </div>)}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={disabled || busy !== null || !url.trim() || !key.trim() || !secret.trim()} onClick={doTest}>{busy === 'test' ? 'Testing…' : 'Test connection'}</Button>
        <Button disabled={disabled || busy !== null || !test?.currencyMatches} onClick={connect}>{busy === 'connect' ? 'Connecting…' : 'Connect and import'}</Button>
      </div>
      <p className="text-xs text-charcoal/60">Your keys are encrypted before they are stored and can never be read back by the browser. Imported products and orders cannot be edited here (the store is the source of truth); you add your costs to them.</p>
    </Card>
  );
}

function MetaSettingsPanel({ i, projectCurrency, onSaved }: { i: IntegrationView; projectCurrency: string; onSaved: () => void }) {
  const cfg = resolveMetaConfig(i.config);
  const convert = !!cfg.currency && cfg.currency !== projectCurrency;
  const [rate, setRate] = useState(cfg.fx_rate ? String(cfg.fx_rate) : '');
  const [name, setName] = useState(i.display_name);
  const [days, setDays] = useState(String(cfg.days_back));
  const [every, setEvery] = useState(String(cfg.sync_interval_hours));
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const save = async () => {
    setMsg(null);
    const fx = Number(rate);
    if (convert && (!rate.trim() || !Number.isFinite(fx) || fx <= 0)) return setMsg({ kind: 'error', text: `Enter the conversion rate as a number above 0 (1 ${cfg.currency} = how many ${projectCurrency}).` });
    setBusy(true);
    try { await api(`/api/integrations/${i.id}/settings`, { displayName: name, config: { days_back: Number(days), sync_interval_hours: Number(every), ...(convert ? { fx_rate: fx } : {}) } }); setMsg({ kind: 'ok', text: convert && fx !== cfg.fx_rate ? 'Settings saved. The new rate is applied to all imported history on the next sync (press Sync now).' : 'Settings saved. A new history range applies from the next Full resync.' }); onSaved(); }
    catch (e) { setMsg({ kind: 'error', text: (e as Error).message }); }
    setBusy(false);
  };
  return (
    <div className="space-y-3 rounded-md border border-champagne p-3">
      <Result msg={msg} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="First sync / full resync reads"><select className={`${sel} w-full`} value={days} onChange={(e) => setDays(e.target.value)}>{[['30', 'the last 30 days'], ['60', 'the last 60 days'], ['90', 'the last 90 days'], ['180', 'the last 6 months'], ['365', 'the last year']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Scheduled sync every"><select className={`${sel} w-full`} value={every} onChange={(e) => setEvery(e.target.value)}>{[['6', '6 hours'], ['12', '12 hours'], ['24', 'day'], ['48', '2 days'], ['168', 'week']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      </div>
      {convert && <div className="max-w-sm"><Field label={`Conversion rate: 1 ${cfg.currency} = how many ${projectCurrency}?`}><Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="e.g. 285" /></Field>
        <p className="mt-1 text-xs text-charcoal/70">This ad account bills in {cfg.currency}. Spend and Meta-reported purchase value are multiplied by this rate when imported. Use the rate you really pay (for example your Payoneer rate including fees) for the most accurate profit.</p></div>}
      <p className="text-xs text-charcoal/70">Andaza reads campaign-level daily results only (spend, impressions, reach, link clicks, landing page views, add to cart, checkout, purchases and purchase value). It never changes anything in your ad account. Link each imported campaign to a product on the Campaigns page so product-level profitability includes its spend.</p>
      <Button loading={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</Button>
    </div>
  );
}

const META_ERRORS: Record<string, string> = {
  not_configured: 'Meta Ads is not set up on this server yet (the Meta app ID and secret are missing). See docs/DEPLOYMENT.md, "Meta Ads setup".',
  oauth_denied: 'Meta sign-in was cancelled, so nothing was connected.',
  oauth_state: 'The Meta sign-in could not be verified (it expired, or was started in another browser). Please start again.',
  session_expired: 'That Meta sign-in expired. Please start again with Connect Meta Ads.',
  forbidden: 'Meta did not allow access to your ad accounts. Make sure you approved ad account access, and that your Facebook user has a role on the Meta app while it is in development mode.',
  auth: 'Meta rejected the sign-in. Please try again.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  rate_limited_store: 'Meta is rate limiting requests. Try again in a few minutes.',
  plan_limit: 'You have reached the integration limit for your plan.',
};
interface MetaAccountChoice { id: string; name: string; currency: string | null; timezone: string | null; statusText: string; selectable: boolean; needsRate: boolean; reason: string | null }
interface MetaSessionInfo { projectCurrency: string; metaUser: string; renewing: { id: string; account: string } | null; accounts: MetaAccountChoice[] }

function AddMeta({ projectId, currency, configured, ready, sessionId, errorCode }: { projectId: string; currency: string; configured: boolean; ready: boolean; sessionId?: string; errorCode?: string }) {
  const router = useRouter();
  const [info, setInfo] = useState<MetaSessionInfo | null>(null);
  const [pick, setPick] = useState(''); const [name, setName] = useState(''); const [rate, setRate] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(errorCode ? (META_ERRORS[errorCode] ?? 'Could not connect Meta Ads. Please try again.') : null);
  const [progress, setProgress] = useState<string | null>(null); const [done, setDone] = useState<string | null>(null);

  // The sign-in came back from Meta: ask the server which ad accounts this user may choose (the token itself never reaches the browser).
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    api<MetaSessionInfo>('/api/integrations/meta/session', { sessionId })
      .then((r) => { if (!live) return; setInfo(r); const ok = r.accounts.filter((a) => a.selectable); if (ok.length === 1) setPick(ok[0].id); })
      .catch((e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [sessionId]);
  const leave = () => { setInfo(null); router.replace(`/p/${projectId}/integrations`); };
  const connect = async () => {
    setErr(null);
    const chosen = info?.accounts.find((a) => a.id === pick);
    const fx = Number(rate);
    if (chosen?.needsRate && (!rate.trim() || !Number.isFinite(fx) || fx <= 0)) return setErr(`Enter the conversion rate as a number above 0 (1 ${chosen.currency} = how many ${currency}).`);
    setBusy(true);
    try {
      const c = await api<{ id: string }>('/api/integrations/meta/connect', { sessionId, adAccountId: pick, displayName: name, ...(chosen?.needsRate ? { fxRate: fx } : {}) });
      setInfo(null);
      setProgress('Connected. Importing campaign results…');
      const r = await syncLoop(c.id, 'incremental', setProgress);
      setDone(r.status === 'error' ? `Connected, but the first sync stopped: ${r.error}` : `Connected. ${summary(r)}.`);
      router.replace(`/p/${projectId}/integrations`);
    } catch (e) { setErr((e as Error).message); }
    setProgress(null); setBusy(false); router.refresh();
  };

  return (
    <Card className="space-y-3">
      <h2 className="flex items-center gap-2 font-medium"><Megaphone size={16} />Connect Meta Ads</h2>
      <p className="text-sm text-charcoal/70">Sign in with Facebook and choose the ad account that runs this store&apos;s ads. Andaza then imports daily campaign results (spend, clicks, purchases) automatically, so you stop typing them in. Read-only: nothing is ever changed in your ad account.</p>
      {!configured && <Notice kind="error">Meta Ads is not set up on this server yet. The administrator must create a Meta app and add its ID and secret. See docs/DEPLOYMENT.md, &quot;Meta Ads setup&quot;.</Notice>}
      {err && <Notice kind="error">{err}</Notice>}
      {done && <Notice kind="ok">{done}</Notice>}
      {progress && <Notice kind="ok">{progress}</Notice>}
      {info && (
        <div className="space-y-3 rounded-md border border-champagne p-3">
          <p className="text-sm">Signed in as <strong>{info.metaUser || 'your Facebook account'}</strong>. {info.renewing ? 'Choose the same ad account this connection was made for.' : `Choose an ad account. If it bills in another currency than ${info.projectCurrency}, you will enter a conversion rate; Andaza never guesses one.`}</p>
          {info.accounts.length === 0 && <Notice kind="error">This Facebook account cannot see any ad accounts. Check that you approved access, and that you have a role on the ad account in Meta Business Settings.</Notice>}
          <div className="space-y-1">
            {info.accounts.map((a) => (
              <label key={a.id} className={`flex items-start gap-2 rounded-md border p-2 text-sm ${a.selectable ? 'cursor-pointer border-champagne' : 'border-champagne/60 opacity-60'}`}>
                <input type="radio" name="meta-account" className="mt-1" disabled={!a.selectable} checked={pick === a.id} onChange={() => setPick(a.id)} />
                <span><strong>{a.name}</strong> <span className="text-xs text-charcoal/60">{a.id} · {a.currency ?? 'unknown currency'} · {a.statusText}</span>{a.reason && <span className="block text-xs text-amber-800">{a.reason}</span>}</span>
              </label>))}
          </div>
          {info.accounts.find((a) => a.id === pick)?.needsRate && (() => { const a = info.accounts.find((x) => x.id === pick)!; return (
            <div className="max-w-sm rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900"><Field label={`Conversion rate: 1 ${a.currency} = how many ${currency}?`}><Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="e.g. 285" /></Field>
              <p className="mt-1 text-xs">This account bills in {a.currency}, this project in {currency}. Spend and Meta-reported purchase value are multiplied by this rate. Use the rate you really pay (for example your Payoneer rate including fees). You can change it later in Settings.</p></div>); })()}
          {!info.renewing && <Field label="Name (optional)"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Defaults to the ad account name" autoComplete="off" /></Field>}
          <div className="flex gap-2"><Button loading={busy} disabled={!pick} onClick={connect}>{busy ? 'Connecting…' : 'Connect and import'}</Button><Button variant="outline" loading={busy} onClick={leave}>Cancel</Button></div>
        </div>)}
      {!info && <a href={configured && ready ? `/api/integrations/meta/start?projectId=${encodeURIComponent(projectId)}` : undefined} aria-disabled={!configured || !ready}
        className={`inline-flex h-10 items-center gap-2 rounded-md bg-brown px-4 text-sm font-medium text-cream ${configured && ready ? 'hover:opacity-90' : 'pointer-events-none opacity-50'}`}><Megaphone size={16} />Connect Meta Ads</a>}
      <p className="text-xs text-charcoal/60">Project currency: {currency}. Ad accounts in another currency are converted at a rate you set. Meta sign-ins last about 60 days; Andaza warns you before one expires. Imported campaigns can&apos;t be edited here (Meta is the source of truth), but you can link each one to a product and keep your own refund, cancellation and RTO counts.</p>
    </Card>
  );
}
