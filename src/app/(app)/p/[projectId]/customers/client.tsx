'use client';
import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Archive, ChevronLeft, ChevronRight, Download, Search, Tag, Upload, Users } from 'lucide-react';
import { LIFECYCLE, LIFECYCLE_LABEL, AT_RISK_DAYS, LOST_DAYS, type Lifecycle } from '@/lib/crm/metrics';
import { normalizeEmail, normalizePhone } from '@/lib/crm/identity';
import { parseCsv, toRecords } from '@/lib/csv';
import { downloadCsv } from '@/lib/download';
import { fmt } from '@/lib/money';
import { createClient } from '@/lib/supabase/client';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { usePending } from '@/lib/use-pending';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Notice } from '@/components/ui/input';

export interface CustomerRow {
  id: string; name: string | null; email: string | null; phone: string | null; city: string | null; source: string; tags: string[]; emailConsent: string; whatsappConsent: string;
  archived: boolean; createdAt: string; emailNorm: string | null; phoneNorm: string | null; segs: string[]; orders: number; sales: number; netRevenue: number; profit: number; lastOrder: string | null; lifecycle: Lifecycle;
}
interface Props { userId: string; projectId: string; currency: string; rows: CustomerRow[]; needsMigration: boolean; error: string | null; hasStore: boolean; segments: { key: string; name: string }[]; initialSegment: string }
type Sort = 'recent' | 'name' | 'orders' | 'revenue' | 'profit' | 'last';
const PAGE = 25;
const consentLabel = (c: string) => (c === 'subscribed' ? 'Subscribed' : c === 'unsubscribed' ? 'Unsubscribed' : 'Not asked');
const sel = 'h-10 rounded-md border border-champagne bg-cream px-2 text-sm';

export function CustomersClient({ userId, projectId, currency, rows, needsMigration, error, hasStore, segments, initialSegment }: Props) {
  const router = useRouter();
  const { href } = useProject();
  const toast = useToast();
  const [q, setQ] = useState(''), [life, setLife] = useState<'all' | Lifecycle>('all'), [consent, setConsent] = useState('all'), [tag, setTag] = useState('all'), [view, setView] = useState<'active' | 'archived'>('active');
  const [seg, setSeg] = useState(initialSegment), [sort, setSort] = useState<Sort>('recent'), [page, setPage] = useState(0), [picked, setPicked] = useState<Set<string>>(new Set());
  const [tagInput, setTagInput] = useState(''), [importing, setImporting] = useState(false), [msg, setMsg] = useState<string | null>(null);

  const tags = useMemo(() => [...new Set(rows.flatMap((r) => r.tags))].sort(), [rows]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase(), digits = s.replace(/\D/g, '');
    const f = rows.filter((r) => (view === 'archived') === r.archived
      && (seg === 'all' || r.segs.includes(seg)) && (life === 'all' || r.lifecycle === life) && (tag === 'all' || r.tags.includes(tag))
      && (consent === 'all' || (consent === 'email' ? r.emailConsent === 'subscribed' : consent === 'whatsapp' ? r.whatsappConsent === 'subscribed' : r.emailConsent !== 'subscribed' && r.whatsappConsent !== 'subscribed'))
      && (!s || `${r.name ?? ''} ${r.email ?? ''} ${r.city ?? ''}`.toLowerCase().includes(s) || (digits.length >= 4 && (r.phone ?? '').replace(/\D/g, '').includes(digits))));
    const cmp: Record<Sort, (a: CustomerRow, b: CustomerRow) => number> = {
      recent: (a, b) => b.createdAt.localeCompare(a.createdAt), name: (a, b) => (a.name ?? a.email ?? '~').localeCompare(b.name ?? b.email ?? '~'),
      orders: (a, b) => b.orders - a.orders, revenue: (a, b) => b.netRevenue - a.netRevenue, profit: (a, b) => b.profit - a.profit, last: (a, b) => (b.lastOrder ?? '').localeCompare(a.lastOrder ?? ''),
    };
    return f.sort(cmp[sort]);
  }, [rows, q, life, consent, tag, view, sort, seg]);
  const pages = Math.max(1, Math.ceil(list.length / PAGE)), cur = Math.min(page, pages - 1), shown = list.slice(cur * PAGE, cur * PAGE + PAGE);
  const allShown = shown.length > 0 && shown.every((r) => picked.has(r.id));
  const reset = () => setPage(0);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const bulk = async (patch: (r: CustomerRow) => Record<string, unknown>, done: string) => {
    setMsg(null);
    const targets = rows.filter((r) => picked.has(r.id));
    for (let i = 0; i < targets.length; i += 20) {
      const results = await Promise.all(targets.slice(i, i + 20).map((r) => createClient().from('customers').update(patch(r)).eq('id', r.id)));
      const bad = results.find((x) => x.error); if (bad?.error) { setMsg(bad.error.message); return; }
    }
    toast.success(done); setPicked(new Set()); router.refresh();
  };
  const [addTag, adding] = usePending(async () => { const t = tagInput.trim().toLowerCase().slice(0, 40); if (!t) return; await bulk((r) => ({ tags: [...new Set([...r.tags, t])].slice(0, 30) }), `Tag "${t}" added to ${picked.size} customers.`); setTagInput(''); });
  const [archive, archiving] = usePending(() => bulk(() => ({ deleted_at: view === 'archived' ? null : new Date().toISOString() }), view === 'archived' ? 'Customers restored.' : 'Customers archived.'));

  const exportCsv = () => downloadCsv('andaza-customers.csv', ['name', 'email', 'phone', 'city', 'orders', 'successful_orders', 'net_revenue', 'profit', 'last_order', 'segment', 'tags', 'email_consent', 'whatsapp_consent'],
    list.map((r) => [r.name, r.email, r.phone, r.city, r.orders, r.sales, r.netRevenue, r.profit, r.lastOrder, LIFECYCLE_LABEL[r.lifecycle], r.tags.join('; '), r.emailConsent, r.whatsappConsent]));

  if (needsMigration) return (
    <div className="mx-auto max-w-3xl space-y-4"><h1 className="font-serif text-3xl text-brown">Customers</h1>
      <Card><EmptyState icon={<Users size={22} />} title="One database update is needed">Run migration <code>0012_customers.sql</code> in the Supabase SQL editor (see the deployment guide), then reload this page. Nothing else changes and your existing data is untouched.</EmptyState></Card></div>);

  const active = rows.filter((r) => !r.archived);
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="font-serif text-3xl text-brown">Customers</h1>
          <p className="mt-1 text-sm text-charcoal/70">{active.length} {active.length === 1 ? 'customer' : 'customers'}. Revenue and profit use the same calculations as your dashboard.</p></div>
        <div className="flex gap-2"><Link href={href('/customers/segments')} className="inline-flex h-10 items-center rounded-md border border-champagne bg-cream px-4 text-sm font-medium hover:bg-champagne/40">Segments</Link><Button variant="outline" onClick={() => setImporting((v) => !v)}><Upload size={16} />Import CSV</Button><Button variant="outline" onClick={exportCsv} disabled={list.length === 0}><Download size={16} />Export CSV</Button></div>
      </div>
      {(error || msg) && <Notice kind="error">{error ?? msg}</Notice>}
      {importing && <ImportPanel userId={userId} projectId={projectId} rows={rows} onClose={() => setImporting(false)} onDone={() => { setImporting(false); router.refresh(); }} />}

      {rows.length === 0 ? (
        <Card><EmptyState icon={<Users size={22} />} title="No customers yet"
          action={<><Link href={href('/integrations')} className="inline-flex h-10 items-center rounded-md bg-brown px-4 text-sm font-medium text-cream hover:bg-brown/90">Open Integrations</Link><Button variant="outline" onClick={() => setImporting(true)}><Upload size={16} />Import CSV</Button></>}>
          {hasStore ? 'Customers are created from your WooCommerce orders. On the Integrations page choose "Full re-sync" once: it re-reads your orders with the buyer details and builds the customer list. You can also import a CSV.' : ''}
        </EmptyState></Card>
      ) : (<>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative"><Search size={15} className="pointer-events-none absolute left-3 top-3 text-charcoal/40" /><Input className="w-64 max-w-full pl-9" aria-label="Search customers" placeholder="Search name, email, phone, city" value={q} onChange={(e) => { setQ(e.target.value); reset(); }} /></div>
          <select aria-label="Segment" className={sel} value={seg} onChange={(e) => { setSeg(e.target.value); reset(); }}>{segments.map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}</select>
          <select aria-label="Customer type" className={sel} value={life} onChange={(e) => { setLife(e.target.value as 'all' | Lifecycle); reset(); }}><option value="all">All types</option>{LIFECYCLE.map((l) => <option key={l} value={l}>{LIFECYCLE_LABEL[l]}</option>)}</select>
          <select aria-label="Marketing consent" className={sel} value={consent} onChange={(e) => { setConsent(e.target.value); reset(); }}><option value="all">Any consent</option><option value="email">Email subscribed</option><option value="whatsapp">WhatsApp subscribed</option><option value="none">No marketing consent</option></select>
          {tags.length > 0 && <select aria-label="Tag" className={sel} value={tag} onChange={(e) => { setTag(e.target.value); reset(); }}><option value="all">All tags</option>{tags.map((t) => <option key={t} value={t}>{t}</option>)}</select>}
          <select aria-label="Sort" className={sel} value={sort} onChange={(e) => setSort(e.target.value as Sort)}><option value="recent">Newest first</option><option value="name">Name A to Z</option><option value="orders">Most orders</option><option value="revenue">Highest revenue</option><option value="profit">Highest profit</option><option value="last">Latest order</option></select>
          <div className="flex rounded-md border border-champagne p-0.5 text-sm" role="group" aria-label="Show">{(['active', 'archived'] as const).map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => { setView(v); reset(); setPicked(new Set()); }} className={`rounded px-3 py-1.5 ${view === v ? 'bg-champagne/70 font-medium text-brown' : 'text-charcoal/70'}`}>{v === 'active' ? 'Active' : 'Archived'}</button>)}</div>
        </div>
        <p className="text-xs text-charcoal/60">Types: <strong>{LIFECYCLE_LABEL.at_risk}</strong> = a repeat buyer whose last order was more than {AT_RISK_DAYS} days ago; <strong>{LIFECYCLE_LABEL.lost}</strong> = more than {LOST_DAYS} days. Only delivered and paid orders count.</p>
        {picked.size > 0 && (
          <Card className="flex flex-wrap items-center gap-2 py-3"><span className="text-sm font-medium">{picked.size} selected</span>
            <Input className="h-9 w-40" placeholder="Add a tag" aria-label="Tag to add" value={tagInput} onChange={(e) => setTagInput(e.target.value)} />
            <Button variant="outline" onClick={addTag} loading={adding} disabled={!tagInput.trim()}><Tag size={15} />Add tag</Button>
            <Button variant="outline" onClick={archive} loading={archiving}><Archive size={15} />{view === 'archived' ? 'Restore' : 'Archive'}</Button>
            <button type="button" className="text-sm underline" onClick={() => setPicked(new Set())}>Clear</button></Card>)}
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[920px] text-sm">
            <thead className="border-b border-champagne text-left text-xs text-brown"><tr>
              <th className="w-8 p-3"><input type="checkbox" aria-label="Select all on this page" checked={allShown} onChange={() => setPicked((p) => { const n = new Set(p); shown.forEach((r) => (allShown ? n.delete(r.id) : n.add(r.id))); return n; })} /></th>
              <th className="p-3">Customer</th><th className="p-3">Type</th><th className="p-3 text-right">Orders</th><th className="p-3 text-right">Net revenue</th><th className="p-3 text-right">Profit</th><th className="p-3">Last order</th><th className="p-3">Marketing</th></tr></thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-charcoal/60">No customers match these filters.</td></tr>}
              {shown.map((r) => (
                <tr key={r.id} className="border-b border-champagne/60 last:border-0 hover:bg-champagne/20">
                  <td className="p-3"><input type="checkbox" aria-label={`Select ${r.name ?? r.email ?? 'customer'}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} /></td>
                  <td className="p-3"><Link className="font-medium text-brown underline-offset-2 hover:underline" href={href(`/customers/${r.id}`)}>{r.name || r.email || r.phone || 'Unnamed customer'}</Link>
                    <div className="max-w-xs truncate text-xs text-charcoal/60">{[r.email, r.phone, r.city].filter(Boolean).join(' · ')}</div>
                    {r.tags.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{r.tags.slice(0, 4).map((t) => <span key={t} className="rounded-full bg-champagne/60 px-2 py-0.5 text-xs">{t}</span>)}</div>}</td>
                  <td className="p-3 whitespace-nowrap">{LIFECYCLE_LABEL[r.lifecycle]}</td>
                  <td className="p-3 text-right">{r.sales}<span className="text-charcoal/50"> / {r.orders}</span></td>
                  <td className="p-3 text-right">{fmt(r.netRevenue, currency)}</td>
                  <td className={`p-3 text-right ${r.profit < 0 ? 'text-red-800' : ''}`}>{r.sales ? fmt(r.profit, currency) : '–'}</td>
                  <td className="p-3 whitespace-nowrap">{r.lastOrder ?? '–'}</td>
                  <td className="p-3 whitespace-nowrap text-xs">Email: {consentLabel(r.emailConsent)}<br />WhatsApp: {consentLabel(r.whatsappConsent)}</td>
                </tr>))}
            </tbody>
          </table>
        </Card>
        <div className="flex items-center justify-between text-sm text-charcoal/70">
          <span>{list.length === 0 ? '0' : `${cur * PAGE + 1}–${Math.min(list.length, cur * PAGE + PAGE)}`} of {list.length}. "Orders" shows successful / all.</span>
          <div className="flex items-center gap-1"><Button variant="outline" aria-label="Previous page" disabled={cur === 0} onClick={() => setPage(cur - 1)}><ChevronLeft size={16} /></Button><span className="px-2">{cur + 1} / {pages}</span><Button variant="outline" aria-label="Next page" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}><ChevronRight size={16} /></Button></div>
        </div>
      </>)}
    </div>
  );
}

/** CSV import: validates every row, skips duplicates (inside the file and against existing customers) and NEVER sets marketing consent. */
function ImportPanel({ userId, projectId, rows, onClose, onDone }: { userId: string; projectId: string; rows: CustomerRow[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<{ ok: Record<string, unknown>[]; dup: number; bad: { line: number; why: string }[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const read = async (f: File | undefined) => {
    setErr(null); setPlan(null);
    if (!f) return;
    if (f.size > 2_000_000) return setErr('That file is larger than 2 MB. Split it into smaller files.');
    const { records, headers } = toRecords(parseCsv(await f.text()));
    const h = headers.map((x) => x.trim().toLowerCase());
    if (!h.includes('email') && !h.includes('phone')) return setErr('The file needs an "email" or "phone" column. Columns used: name, email, phone, city, country, tags.');
    const emails = new Set(rows.map((r) => r.emailNorm).filter(Boolean)), phones = new Set(rows.map((r) => r.phoneNorm).filter(Boolean));
    const ok: Record<string, unknown>[] = [], bad: { line: number; why: string }[] = []; let dup = 0;
    records.slice(0, 5000).forEach((rec, i) => {
      const g = (k: string) => (rec[k] ?? rec[k.toUpperCase()] ?? Object.entries(rec).find(([x]) => x.trim().toLowerCase() === k)?.[1] ?? '').trim();
      const em = normalizeEmail(g('email')), ph = normalizePhone(g('phone'));
      if (g('email') && !em) return bad.push({ line: i + 2, why: 'invalid email' });
      if (g('phone') && !ph) return bad.push({ line: i + 2, why: 'invalid phone' });
      if (!em && !ph) return bad.push({ line: i + 2, why: 'no email or phone' });
      if ((em && emails.has(em)) || (ph && phones.has(ph))) { dup++; return; }
      if (em) emails.add(em); if (ph) phones.add(ph);
      ok.push({ user_id: userId, project_id: projectId, source: 'import', name: g('name').slice(0, 200) || null, email: em ? g('email').slice(0, 320) : null, email_normalized: em, phone: g('phone').slice(0, 40) || null, phone_normalized: ph,
        city: g('city').slice(0, 120) || null, country: g('country').slice(0, 2).toUpperCase() || null, tags: g('tags').split(/[;,|]/).map((t) => t.trim().toLowerCase().slice(0, 40)).filter(Boolean).slice(0, 30) });
    });
    setPlan({ ok, dup, bad });
  };
  const [run, running] = usePending(async () => {
    if (!plan?.ok.length) return;
    for (let i = 0; i < plan.ok.length; i += 200) {
      const { error } = await createClient().from('customers').insert(plan.ok.slice(i, i + 200));
      if (error) return setErr(error.message);
    }
    toast.success(`${plan.ok.length} customers imported.`); onDone();
  });
  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-3"><div><h2 className="font-medium">Import customers from CSV</h2>
        <p className="text-sm text-charcoal/70">Columns: <code>name, email, phone, city, country, tags</code> (email or phone is required). Duplicates are skipped. Imported customers are marked <strong>not asked</strong> for marketing: you can only change that from their profile.</p></div>
        <button type="button" className="text-sm underline" onClick={onClose}>Close</button></div>
      <input ref={file} type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={(e) => read(e.target.files?.[0])} className="text-sm" />
      {err && <Notice kind="error">{err}</Notice>}
      {plan && <div className="space-y-2 text-sm"><p><strong>{plan.ok.length}</strong> ready to import, <strong>{plan.dup}</strong> duplicates skipped, <strong>{plan.bad.length}</strong> rows with problems.</p>
        {plan.bad.length > 0 && <ul className="list-disc pl-5 text-xs text-charcoal/70">{plan.bad.slice(0, 5).map((b) => <li key={b.line}>Row {b.line}: {b.why}</li>)}{plan.bad.length > 5 && <li>and {plan.bad.length - 5} more</li>}</ul>}
        <Button onClick={run} loading={running} disabled={plan.ok.length === 0}>Import {plan.ok.length} customers</Button></div>}
    </Card>
  );
}
