'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, FileText, Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { REPORT_CSV_HEADERS, buildCampaignReport, reportCsvRows } from '@/lib/campaign-report';
import { addDays, daysBetween, localISO, monthRanges, presetRange } from '@/lib/dates';
import { buildDashboard } from '@/lib/dashboard';
import { downloadCsv } from '@/lib/download';
import { fmt, fmtX } from '@/lib/money';
import type { Order } from '@/lib/orders';
import type { MetricRow } from '@/lib/rollup';
import type { Ad, AdSet, Campaign } from '@/lib/types';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { useProject } from '@/components/project-context';
import { Result } from '@/components/toast';
import { useConfirm } from '@/components/confirm';

interface Snapshot { id: string; title: string; kind: string; created_at: string; snapshot: unknown }
interface Props { currency: string; campaigns: Campaign[]; adSets: AdSet[]; ads: Ad[]; metrics: MetricRow[]; orders: Order[]; products: ProductWithCosts[]; snapshots: Snapshot[] }
const OPT = { countShipping: true, writeOffReturnedCost: false };
type Range = { from: string; to: string };
const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, '-').toLowerCase().replace(/^-|-$/g, '') || 'campaign';

export function ReportsSection({ currency, campaigns, adSets, ads, metrics, orders, products, snapshots }: Props) {
  const ask = useConfirm();
  const router = useRouter();
  const { project, href } = useProject();
  const tz = project.timezone;
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [a, setA] = useState<Range | null>(null);
  const [b, setB] = useState<Range | null>(null);
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => { const n = new Date(); setNow(n); const r = presetRange('last30', n, tz); setA(r); setB({ from: addDays(r.from, -30), to: addDays(r.from, -1) }); }, []);

  const reports = useMemo(() => campaigns.map((c) => {
    const p = products.find((x) => x.id === c.product_id) ?? null;
    const rules = { multiplier: c.winning_multiplier, minPurchases: c.min_purchases, minSpend: c.min_spend, minDays: c.min_days };
    return { c, p, rules, rep: buildCampaignReport({ campaign: c, product: p && { name: p.name, selling_price: p.selling_price, costs: p.costs }, adSets, ads, metrics, orders, rules, opt: OPT }) };
  }), [campaigns, products, adSets, ads, metrics, orders]);

  const pdf = async (i: number) => {
    const { c, p, rules, rep } = reports[i];
    setBusy(c.id); setMsg(null);
    try {
      const { downloadCampaignPdf } = await import('@/lib/pdf');
      await downloadCampaignPdf({ campaignName: c.name, status: c.status, budgetType: c.budget_type, startDate: c.start_date, endDate: c.end_date, productName: p?.name ?? null, currency, ...rules, countShipping: OPT.countShipping, report: rep, generatedAt: localISO(new Date(), tz), projectName: project.name });
    } catch (e) { setMsg({ kind: 'error', text: `Could not create the PDF: ${e instanceof Error ? e.message : 'unknown error'}` }); }
    setBusy('');
  };

  const ctx = { campaigns, adSets, ads };
  const valid = (r: Range | null) => !!r && r.from !== '' && r.to !== '' && r.to >= r.from;
  const da = useMemo(() => (valid(a) ? buildDashboard(orders, metrics, ctx, a!.from, a!.to, OPT) : null), [a, orders, metrics, campaigns, adSets, ads]); // eslint-disable-line react-hooks/exhaustive-deps
  const db = useMemo(() => (valid(b) ? buildDashboard(orders, metrics, ctx, b!.from, b!.to, OPT) : null), [b, orders, metrics, campaigns, adSets, ads]); // eslint-disable-line react-hooks/exhaustive-deps

  const months = useMemo(() => {
    if (!now) return [];
    return monthRanges(localISO(now, tz), 6).map((m) => ({ label: m.label, d: buildDashboard(orders, metrics, ctx, m.from, m.to, OPT) }));
  }, [now, orders, metrics, campaigns, adSets, ads]); // eslint-disable-line react-hooks/exhaustive-deps

  const compareRows = [
    ...(da && db ? [{ id: 'all', name: 'Whole business', A: { spend: da.total.adSpend, revenue: da.total.revenueBase, profit: da.total.netProfit, roas: da.total.adSpend > 0 ? da.total.revenueBase / da.total.adSpend : null },
      B: { spend: db.total.adSpend, revenue: db.total.revenueBase, profit: db.total.netProfit, roas: db.total.adSpend > 0 ? db.total.revenueBase / db.total.adSpend : null } }] : []),
    ...(da && db ? campaigns.map((c) => { const x = da.byCampaign.find((r) => r.id === c.id)!, y = db.byCampaign.find((r) => r.id === c.id)!;
      return { id: c.id, name: c.name, A: { spend: x.spend, revenue: x.revenue, profit: x.profit, roas: x.roas }, B: { spend: y.spend, revenue: y.revenue, profit: y.profit, roas: y.roas } }; }).filter((r) => r.A.spend + r.B.spend + r.A.revenue + r.B.revenue > 0) : []),
  ];
  const quick = (kind: 'last30' | 'month') => {
    if (!now) return;
    if (kind === 'last30') { const r = presetRange('last30', now, tz); setA(r); setB({ from: addDays(r.from, -30), to: addDays(r.from, -1) }); }
    else { setA(presetRange('thisMonth', now, tz)); setB(presetRange('lastMonth', now, tz)); }
  };
  const exportCompare = () => downloadCsv('andaza-period-comparison.csv', ['scope', 'a_from', 'a_to', 'a_spend', 'a_revenue', 'a_net_profit', 'a_roas', 'b_from', 'b_to', 'b_spend', 'b_revenue', 'b_net_profit', 'b_roas', 'profit_change'],
    compareRows.map((r) => [r.name, a!.from, a!.to, r.A.spend, r.A.revenue, r.A.profit, r.A.roas, b!.from, b!.to, r.B.spend, r.B.revenue, r.B.profit, r.B.roas, r.A.profit - r.B.profit]));

  const delSnap = async (s: Snapshot) => {
    if (!(await ask(`Delete the snapshot "${s.title}"?`))) return;
    const { error } = await createClient().from('saved_reports').delete().eq('id', s.id);
    if (error) return setMsg({ kind: 'error', text: error.message });
    router.refresh();
  };
  const headline = (s: Snapshot) => {
    const sn = s.snapshot as { profit?: { netProfit?: number; netCollected?: number }; result?: { contribution?: number; breakevenRoas?: number | null }; currency?: string } | null;
    const cur = sn?.currency ?? currency;
    if (s.kind === 'campaign_profit' && sn?.profit) return `Net profit after ads ${fmt(sn.profit.netProfit ?? null, cur)} on collected revenue ${fmt(sn.profit.netCollected ?? null, cur)}`;
    if (s.kind === 'unit_economics' && sn?.result) return `Contribution ${fmt(sn.result.contribution ?? null, cur)}, breakeven ROAS ${sn.result.breakevenRoas == null ? 'not viable' : fmtX(sn.result.breakevenRoas)}`;
    return '';
  };
  const pct = (x: number | null) => fmtX(x);
  const delta = (x: number) => <span className={x < 0 ? 'text-red-800' : x > 0 ? 'text-green-800' : ''}>{x > 0 ? '+' : ''}{fmt(x, currency)}</span>;

  return (
    <div className="space-y-6">
      <Result msg={msg} />
      <section className="space-y-3">
        <h2 className="font-serif text-xl text-brown">Campaign reports</h2>
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="border-b border-champagne text-left text-xs uppercase text-brown"><tr>{['Campaign', 'Ad spend', 'Attributed ROAS', 'Real net profit', 'Confirmed winners', 'Report'].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
            <tbody>
              {reports.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-charcoal/60">No campaigns yet.</td></tr>}
              {reports.map(({ c, rep }, i) => (
                <tr key={c.id} className="border-b border-champagne/60 last:border-0">
                  <td className="p-2"><Link className="underline" href={href(`/campaigns/${c.id}`)}>{c.name}</Link></td><td className="p-2">{fmt(rep.total.agg.spend, currency)}</td><td className="p-2">{fmtX(rep.total.k.roas)}</td>
                  <td className={`p-2 ${rep.real.netProfit < 0 ? 'text-red-800' : ''}`}>{rep.real.orders === 0 ? <span className="text-charcoal/60">no tagged orders</span> : fmt(rep.real.netProfit, currency)}</td>
                  <td className="p-2">{rep.creatives.filter((x) => x.verdict === 'confirmed_winner').length}</td>
                  <td className="p-2 whitespace-nowrap">
                    <Button variant="ghost" disabled={busy === c.id} onClick={() => pdf(i)} aria-label={`PDF report for ${c.name}`}><FileText size={16} />PDF</Button>
                    <Button variant="ghost" onClick={() => downloadCsv(`andaza-${slug(c.name)}-results.csv`, REPORT_CSV_HEADERS, reportCsvRows(rep))} aria-label={`CSV for ${c.name}`}><Download size={16} />CSV</Button>
                  </td>
                </tr>))}
            </tbody>
          </table>
        </Card>
        <p className="text-xs text-charcoal/60">Each PDF covers one campaign: attributed results, real results from tagged orders, audience and creative tables, winner status, your thresholds and the attribution caveats.</p>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl text-brown">Historical performance</h2>
        <Card className="space-y-3">
          <h3 className="text-sm font-medium">Compare two periods</h3>
          {a && b && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Period A from"><Input type="date" value={a.from} onChange={(e) => setA({ ...a, from: e.target.value })} /></Field><Field label="A to"><Input type="date" value={a.to} onChange={(e) => setA({ ...a, to: e.target.value })} /></Field>
              <Field label="Period B from"><Input type="date" value={b.from} onChange={(e) => setB({ ...b, from: e.target.value })} /></Field><Field label="B to"><Input type="date" value={b.to} onChange={(e) => setB({ ...b, to: e.target.value })} /></Field>
              <Button variant="outline" onClick={() => quick('last30')}>Last 30 vs previous 30</Button><Button variant="outline" onClick={() => quick('month')}>This month vs last month</Button>
              <Button variant="outline" onClick={exportCompare} disabled={compareRows.length === 0}><Download size={16} />CSV</Button>
            </div>)}
          {a && b && (!valid(a) || !valid(b)) && <Notice kind="error">Each period needs a start date on or before its end date.</Notice>}
          {a && b && valid(a) && valid(b) && daysBetween(a.from, a.to) !== daysBetween(b.from, b.to) && <Notice kind="ok">The periods have different lengths ({daysBetween(a.from, a.to)} vs {daysBetween(b.from, b.to)} days), so compare ROAS rather than totals.</Notice>}
          <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-sm">
            <thead className="border-b border-champagne text-left text-xs uppercase text-brown"><tr>{['Scope', 'A spend', 'A revenue', 'A ROAS', 'A net profit', 'B spend', 'B revenue', 'B ROAS', 'B net profit', 'Profit change (A − B)'].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
            <tbody>
              {compareRows.length === 0 && <tr><td colSpan={10} className="p-4 text-center text-charcoal/60">No data in the chosen periods.</td></tr>}
              {compareRows.map((r) => (
                <tr key={r.id} className="border-b border-champagne/60 last:border-0"><td className="p-2 font-medium">{r.name}</td>
                  <td className="p-2">{fmt(r.A.spend, currency)}</td><td className="p-2">{fmt(r.A.revenue, currency)}</td><td className="p-2">{pct(r.A.roas)}</td><td className="p-2">{fmt(r.A.profit, currency)}</td>
                  <td className="p-2">{fmt(r.B.spend, currency)}</td><td className="p-2">{fmt(r.B.revenue, currency)}</td><td className="p-2">{pct(r.B.roas)}</td><td className="p-2">{fmt(r.B.profit, currency)}</td>
                  <td className="p-2">{delta(r.A.profit - r.B.profit)}</td></tr>))}
            </tbody></table></div>
          <p className="text-xs text-charcoal/60">Revenue and profit use delivered + collected orders by order date; campaign rows use orders tagged to the campaign. Delivery and collection lag means the latest days can still change.</p>
        </Card>
        <Card className="overflow-x-auto p-0">
          <h3 className="p-3 text-sm font-medium">Last 6 months</h3>
          <table className="w-full min-w-[640px] text-sm"><thead className="border-y border-champagne text-left text-xs uppercase text-brown"><tr>{['Month', 'Ad spend', 'Collected revenue', 'Sales', 'Real ROAS', 'Net profit'].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
            <tbody>{months.map(({ label, d }) => (
              <tr key={label} className="border-b border-champagne/60 last:border-0"><td className="p-2">{label}</td><td className="p-2">{fmt(d.total.adSpend, currency)}</td><td className="p-2">{fmt(d.total.revenueBase, currency)}</td><td className="p-2">{d.total.sales}</td>
                <td className="p-2">{pct(d.total.adSpend > 0 ? d.total.revenueBase / d.total.adSpend : null)}</td><td className={`p-2 ${d.total.netProfit < 0 ? 'text-red-800' : ''}`}>{fmt(d.total.netProfit, currency)}</td></tr>))}</tbody></table>
        </Card>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl text-brown">Saved snapshots</h2>
        <Card className="space-y-2">
          {snapshots.length === 0 && <p className="text-sm text-charcoal/60">No snapshots yet. Save one from Unit Economics or the profit calculator above. A snapshot freezes the inputs and results at that moment, so later cost changes never rewrite history.</p>}
          {snapshots.map((s) => (
            <details key={s.id} className="rounded-md border border-champagne p-2">
              <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm"><span><strong>{s.title}</strong> <span className="text-xs text-charcoal/60">· {s.kind.replace('_', ' ')} · {s.created_at.slice(0, 10)}</span></span>
                <Button variant="ghost" aria-label={`Delete ${s.title}`} onClick={(e) => { e.preventDefault(); delSnap(s); }}><Trash2 size={16} /></Button></summary>
              {headline(s) && <p className="mt-1 text-sm">{headline(s)}</p>}
              <pre className="mt-2 max-h-64 overflow-auto rounded bg-champagne/30 p-2 text-xs">{JSON.stringify(s.snapshot, null, 2)}</pre>
            </details>))}
        </Card>
      </section>
    </div>
  );
}
