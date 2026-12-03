'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, History, KeyRound, Link2Off, RefreshCw, Settings2, Store } from 'lucide-react';
import { DEFAULT_STATUS_MAP, resolveWooConfig, type StatusRule } from '@/lib/integrations/config';
import { STATUS_TEXT, formatWhen, type IntegrationView, type RunView } from '@/lib/integrations/view';
import type { SyncResult } from '@/lib/integrations/sync-engine';
import { ORDER_STATUSES } from '@/lib/orders';
import { fmtNum } from '@/lib/money';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';

interface Props { projectId: string; currency: string; timezone: string; ready: boolean; missing: string[]; cronConfigured: boolean; integrations: IntegrationView[]; runs: RunView[]; error: string | null }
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
async function syncLoop(id: string, mode: 'incremental' | 'full', progress: (t: string) => void): Promise<SyncResult> {
  let totals = { orders: 0, products: 0 }, locked = 0, last: SyncResult | null = null;
  for (let i = 0; i < 80; i++) {
    const r = await api<SyncResult>(`/api/integrations/${id}/sync`, { mode: i === 0 ? mode : 'incremental' });   // later calls resume the paused run
    last = r;
    if (r.status === 'locked') { if (++locked > 5) return r; progress('Another sync is already running… waiting'); await sleep(3000); continue; }
    totals = { orders: totals.orders + (r.stats?.orders?.inserted ?? 0) + (r.stats?.orders?.updated ?? 0), products: totals.products + (r.stats?.products?.inserted ?? 0) + (r.stats?.products?.updated ?? 0) };
    progress(`Syncing… ${totals.products} products and ${totals.orders} orders processed so far`);
    if (r.done) return r;
  }
  return last!;
}
const summary = (r: SyncResult) => {
  const o = r.stats?.orders;
  const parts = [`${r.stats?.products?.inserted ?? 0} new products`, `${o?.inserted ?? 0} new orders`, `${o?.updated ?? 0} orders updated`];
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

      {p.integrations.map((i) => <IntegrationCard key={i.id} i={i} runs={p.runs.filter((r) => r.integration_id === i.id)} timezone={p.timezone} currency={p.currency} />)}
      <AddWoo projectId={p.projectId} currency={p.currency} disabled={!p.ready || !!p.error} />

      <Card className="space-y-1 opacity-80">
        <h2 className="flex items-center gap-2 font-medium"><Store size={16} />Meta Ads</h2>
        <p className="text-sm text-charcoal/70">Not available yet. Secure sign-in with Meta, ad account selection and campaign / ad set / ad insights will arrive in the next release. Until then, enter ad results on Ad Performance.</p>
      </Card>
    </div>
  );
}

function StatusBadge({ s }: { s: IntegrationView['status'] }) {
  const tone = s === 'connected' ? 'bg-green-100 text-green-900' : s === 'needs_attention' ? 'bg-amber-100 text-amber-900' : 'bg-champagne/60 text-charcoal';
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{STATUS_TEXT[s]}</span>;
}

function IntegrationCard({ i, runs, timezone, currency }: { i: IntegrationView; runs: RunView[]; timezone: string; currency: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [open, setOpen] = useState<'settings' | 'history' | 'keys' | null>(null);
  const disconnected = i.status === 'disconnected';
  const paused = ['products', 'orders'].includes(i.sync_state?.phase ?? '');
  const unmapped = i.sync_state?.unmapped ?? [];

  const run = async (mode: 'incremental' | 'full') => {
    if (mode === 'full' && !confirm('Run a full resync? It re-reads the whole catalogue and your order history from the store. Costs you entered stay as they are.')) return;
    setBusy(true); setMsg(null); setProgress('Starting…');
    try {
      const r = await syncLoop(i.id, mode, setProgress);
      setMsg(r.status === 'error' ? { kind: 'error', text: r.error ?? 'The sync failed.' } : r.status === 'locked' ? { kind: 'error', text: 'Another sync is still running. Try again in a minute.' } : { kind: 'ok', text: `${r.done ? 'Sync complete' : 'Sync paused'}: ${summary(r)}.` });
    } catch (e) { setMsg({ kind: 'error', text: (e as Error).message }); }
    setProgress(null); setBusy(false); router.refresh();
  };
  const disconnect = async () => {
    if (!confirm(`Disconnect ${i.display_name}? Syncing stops and the stored API keys are deleted. Everything already imported stays in this project.`)) return;
    setBusy(true); setMsg(null);
    try { await api(`/api/integrations/${i.id}/disconnect`, {}); setOpen(null); } catch (e) { setMsg({ kind: 'error', text: (e as Error).message }); }
    setBusy(false); router.refresh();
  };

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 font-medium"><Store size={16} />{i.display_name}<StatusBadge s={i.status} /></h2>
          <p className="text-xs text-charcoal/60">WooCommerce · {i.external_account_id}</p>
        </div>
        <div className="text-right text-xs text-charcoal/70">
          <p>Last sync: <strong>{formatWhen(i.last_sync_at, timezone)}</strong>{i.last_sync_status === 'success' && <CheckCircle2 size={12} className="ml-1 inline text-green-700" />}</p>
          <p>{fmtNum(i.products, 0)} products · {fmtNum(i.orders, 0)} orders imported</p>
        </div>
      </div>
      {i.last_error && <Notice kind="error">{i.last_error}</Notice>}
      {unmapped.length > 0 && <Notice kind="ok">The store uses order statuses Andaza does not know yet ({unmapped.join(', ')}). They are imported as &quot;confirmed, unpaid&quot; (never as a sale). Map them in Settings so profit is right.</Notice>}
      {paused && !busy && !disconnected && <Notice kind="ok">A previous sync was paused part-way. Press Sync now to continue it.</Notice>}
      {progress && <Notice kind="ok">{progress}</Notice>}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

      <div className="flex flex-wrap gap-2">
        {!disconnected && <Button disabled={busy} onClick={() => run('incremental')}><RefreshCw size={16} className={busy ? 'animate-spin' : ''} />{busy ? 'Syncing…' : paused ? 'Continue sync' : 'Sync now'}</Button>}
        {!disconnected && <Button variant="outline" disabled={busy} onClick={() => run('full')}>Full resync</Button>}
        {(disconnected || i.status === 'needs_attention') && <Button variant={disconnected ? 'primary' : 'outline'} disabled={busy} onClick={() => setOpen(open === 'keys' ? null : 'keys')}><KeyRound size={16} />{disconnected ? 'Reconnect' : 'Update API keys'}</Button>}
        <Button variant="outline" disabled={busy} onClick={() => setOpen(open === 'settings' ? null : 'settings')}><Settings2 size={16} />Settings</Button>
        <Button variant="outline" onClick={() => setOpen(open === 'history' ? null : 'history')}><History size={16} />History</Button>
        {!disconnected && <Button variant="ghost" disabled={busy} onClick={disconnect}><Link2Off size={16} />Disconnect</Button>}
      </div>
      {disconnected && <p className="text-xs text-charcoal/60">Disconnected {formatWhen(i.disconnected_at, timezone)}. Imported products and orders are kept. Reconnect with API keys for the same store to resume.</p>}

      {open === 'keys' && <KeyForm id={i.id} onDone={() => { setOpen(null); router.refresh(); }} />}
      {open === 'settings' && <SettingsPanel i={i} currency={currency} onSaved={() => router.refresh()} />}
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
      <Button disabled={busy || !key.trim() || !secret.trim()} onClick={go}>{busy ? 'Checking…' : 'Save keys and reconnect'}</Button>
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
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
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
      <Button disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</Button>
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
          <td className="p-2"><span className={r.status === 'error' ? 'text-red-800' : r.status === 'partial' ? 'text-amber-800' : ''}>{r.status}</span>{r.error && <div className="text-xs text-red-800">{r.error}</div>}{(r.stats?.failures?.length ?? 0) > 0 && <div className="text-xs text-amber-800">{r.stats!.failures![0].error}</div>}</td>
          <td className="p-2 text-xs">{r.stats ? `${(r.stats.products?.inserted ?? 0)} products, ${(r.stats.orders?.inserted ?? 0)} new / ${(r.stats.orders?.updated ?? 0)} updated orders` : '—'}</td>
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
