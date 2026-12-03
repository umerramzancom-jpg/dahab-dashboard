'use client';
import { useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { blended } from '@/lib/calc';
import { presetRange } from '@/lib/dates';
import { funnel, profit, type Order } from '@/lib/orders';
import { totalAgg, type MetricRow } from '@/lib/rollup';
import { fmt, fmtPct, fmtX } from '@/lib/money';
import type { Ad, AdSet, Campaign } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';
import { Result } from '@/components/toast';
import { usePending } from '@/lib/use-pending';

interface Props { userId: string; currency: string; campaigns: Campaign[]; adSets: AdSet[]; ads: Ad[]; metrics: MetricRow[]; orders: Order[]; error: string | null }

export function ProfitClient({ userId, currency, campaigns, adSets, ads, metrics, orders, error }: Props) {
  const { project, href } = useProject();
  const [scope, setScope] = useState('');
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [countShipping, setCountShipping] = useState(true);
  const [writeOff, setWriteOff] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const preset = (k: 'last7' | 'last30' | 'thisMonth' | 'all') => {
    if (k === 'all') { setFrom(''); setTo(''); return; }
    const r = presetRange(k, new Date(), project.timezone); setFrom(r.from); setTo(r.to);
  };

  const r = useMemo(() => {
    const inRange = (d: string) => (!from || d >= from) && (!to || d <= to);
    const dated = orders.filter((o) => inRange(o.order_date));
    const scoped = scope ? dated.filter((o) => o.campaign_id === scope) : dated;
    const rows = metrics.filter((m) => inRange(m.metric_date));
    const att = totalAgg(rows, scope ? [scope] : campaigns.map((c) => c.id), adSets, ads);
    const p = profit(scoped, { countShipping, writeOffReturnedCost: writeOff }, att.spend);
    const b = blended(p.revenueBase, p.contribution, p.sales, att.spend);
    return { p, b, att, f: funnel(scoped), untagged: scope ? dated.filter((o) => !o.campaign_id).length : 0, count: scoped.length };
  }, [orders, metrics, campaigns, adSets, ads, scope, from, to, countShipping, writeOff]);
  const { p, b, att } = r;

  const _save = async () => {
    const title = `${scope ? campaigns.find((c) => c.id === scope)?.name : 'All business'} profit ${from || 'start'} to ${to || 'today'}`;
    const { error } = await createClient().from('saved_reports').insert({
      user_id: userId, project_id: project.id, campaign_id: scope || null, title, kind: 'campaign_profit',
      snapshot: { scope: scope || 'all', from, to, options: { countShipping, writeOffReturnedCost: writeOff }, profit: p, funnel: r.f, attributed: att, currency, savedAt: new Date().toISOString() },
    });
    setMsg(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Snapshot saved. Find it under Saved snapshots below.' });
  };
  const [save, saveBusy] = usePending(_save);

  const line = (label: string, v: number, o?: { sign?: '−' | '+'; bold?: boolean; note?: string }) => (
    <tr className="border-b border-champagne/60 last:border-0">
      <td className={`py-1.5 ${o?.bold ? 'font-medium' : 'pl-3 text-charcoal/80'}`}>{o?.sign ? `${o.sign} ` : ''}{label}{o?.note && <span className="block text-xs text-charcoal/50">{o.note}</span>}</td>
      <td className={`py-1.5 text-right align-top ${o?.bold ? 'font-medium' : ''} ${o?.bold && v < 0 ? 'text-red-800' : ''}`}>{fmt(v, currency)}</td>
    </tr>);

  return (
    <div className="space-y-4">
      <h1 className="font-serif text-2xl text-brown">Profitability Reports</h1>
      {error && <Notice kind="error">{error}</Notice>}
      <Card className="space-y-3">
        <h2 className="font-medium">Campaign profit calculator (from real orders)</h2>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Scope"><select className="h-10 rounded-md border border-champagne bg-cream px-2 text-sm" value={scope} onChange={(e) => setScope(e.target.value)}><option value="">Whole business</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Button variant="outline" onClick={() => preset('last7')}>Last 7 days</Button><Button variant="outline" onClick={() => preset('last30')}>Last 30 days</Button><Button variant="outline" onClick={() => preset('thisMonth')}>This month</Button><Button variant="outline" onClick={() => preset('all')}>All time</Button>
        </div>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={countShipping} onChange={(e) => setCountShipping(e.target.checked)} />Count shipping charged to customers as revenue</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={writeOff} onChange={(e) => setWriteOff(e.target.checked)} />Write off product cost on returned / RTO orders (goods not restocked)</label>
        </div>
      </Card>

      {r.count === 0 && <Notice kind="error">No orders in this scope and period. Add orders on Orders &amp; Returns; until then revenue is zero and ad spend shows as a loss.</Notice>}
      {scope && r.untagged > 0 && <Notice kind="error">{r.untagged} order(s) in this period have no campaign tag and are not included in this campaign&apos;s profit. Tag them on Orders &amp; Returns if they came from it.</Notice>}
      {p.sales === 0 && r.count > 0 && <Notice kind="error">None of these orders are successful sales yet (delivered and collected), so revenue is zero. Costs already incurred are still shown.</Notice>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label="Net collected revenue" value={fmt(p.netCollected, currency)} help={`${p.sales} successful sales of ${r.count} orders`} />
        <Metric label="Contribution before ads" value={fmt(p.contribution, currency)} tone={p.contribution < 0 ? 'bad' : undefined} />
        <Metric label="Net profit after ads" value={fmt(p.netProfit, currency)} tone={p.netProfit < 0 ? 'bad' : p.netProfit > 0 ? 'good' : undefined} help={`Net margin ${fmtPct(p.netMarginPct)}`} />
        <Metric label="Real ROAS (collected ÷ spend)" value={fmtX(b.roas)} help={`Breakeven ROAS ${b.breakevenRoas === null ? 'not viable' : fmtX(b.breakevenRoas)}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="overflow-x-auto"><table className="w-full min-w-[420px] text-sm"><tbody>
          {line('Gross revenue (successful sales)', p.gross, { bold: true, note: 'Items × price on delivered + collected orders only' })}
          {line('Discounts', p.discounts, { sign: '−' })}
          {line('Refunds', p.refunds, { sign: '−', note: 'Only on counted sales, to avoid double counting returns' })}
          {line('Net collected revenue', p.netCollected, { bold: true })}
          {countShipping && line('Shipping charged to customers', p.shippingRevenue, { sign: '+' })}
          {line('Product, packaging & insert costs', p.productCosts, { sign: '−', note: writeOff ? 'Includes returned / RTO goods written off' : 'Sales only; returned stock assumed restocked' })}
          {line('Delivery expenses', p.delivery, { sign: '−' })}
          {line('COD / collection fees', p.codFee, { sign: '−' })}
          {line('Gateway fees', p.gatewayFee, { sign: '−' })}
          {line('RTO expenses', p.rto, { sign: '−', note: 'Costs entered on any order' })}
          {line('Return shipping', p.returnShipping, { sign: '−' })}
          {line('Other costs', p.other, { sign: '−' })}
          {line('Contribution before advertising', p.contribution, { bold: true })}
          {line('Advertising spend (Meta)', p.adSpend, { sign: '−', note: 'From Ad Performance, no double counting' })}
          {line('Net profit after advertising', p.netProfit, { bold: true })}
        </tbody></table></Card>
        <div className="space-y-3">
          <Card className="space-y-1 text-sm">
            <h3 className="font-medium">Blended economics (actual orders)</h3>
            <p>AOV: <strong>{fmt(b.aov, currency)}</strong> · Weighted avg contribution: <strong>{fmt(b.avgContribution, currency)}</strong></p>
            <p>Blended breakeven ROAS: <strong>{b.breakevenRoas === null ? 'Not viable (contribution ≤ 0)' : fmtX(b.breakevenRoas)}</strong> · Net margin: <strong>{fmtPct(b.netMarginPct)}</strong></p>
            <p className="text-xs text-charcoal/60">Revenue base = net collected revenue{countShipping ? ' + shipping charged' : ''}. AOV = revenue base ÷ successful sales.</p>
          </Card>
          <Card className="space-y-1 text-sm">
            <h3 className="font-medium">Meta-attributed vs actually collected</h3>
            <p>Attributed purchase value: <strong>{fmt(att.value, currency)}</strong> from <strong>{att.purchases}</strong> purchases</p>
            <p>Collected revenue: <strong>{fmt(p.revenueBase, currency)}</strong> from <strong>{p.sales}</strong> sales</p>
            <p>Attributed ROAS: <strong>{att.spend > 0 ? fmtX(att.value / att.spend) : '—'}</strong> · Real ROAS: <strong>{fmtX(b.roas)}</strong></p>
            <p className="text-xs text-charcoal/60">Gaps come from COD cancellations, RTO, returns, refunds, attribution windows and untagged orders. Judge profitability by the real figures.</p>
          </Card>
          <Card className="space-y-1 text-xs text-charcoal/70">
            <h3 className="text-sm font-medium text-charcoal">What is and isn&apos;t included</h3>
            <ul className="list-disc space-y-1 pl-4">
              <li>A <strong>successful sale</strong> is delivered + payment collected (or partially refunded). Pending, cancelled, returned, RTO, unpaid and fully refunded orders add no revenue.</li>
              <li>Courier, RTO, return, fee and other costs count for <strong>every order they were entered on</strong>, because they were really incurred.</li>
              <li>Product cost counts for successful sales only, unless you tick write-off.</li>
              <li>Each cost is entered once per order (one row per cost type), so delivery, returns and RTO are not double counted.</li>
              <li>Rent, utilities and other overheads are not included unless entered as an order cost.</li>
              <li>Orders are matched to a campaign only by the campaign you tag on the order.</li>
              <li>Order cost snapshots keep past profit stable when you later change product costs.</li>
            </ul>
          </Card>
          <div className="flex items-center gap-2"><Button onClick={save} loading={saveBusy}>Save snapshot</Button><Result msg={msg} /></div>
        </div>
      </div>
      <p className="text-xs text-charcoal/60">Funnel in this scope: placed {r.f.placed} · confirmed {r.f.confirmed} · shipped {r.f.shipped} · delivered {r.f.delivered} · collected {r.f.collected} · cancelled {r.f.cancelled} · returned {r.f.returned} · RTO {r.f.rto}.</p>
    </div>
  );
}
