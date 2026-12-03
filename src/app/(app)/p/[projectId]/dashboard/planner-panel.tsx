'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { fmt, fmtPct, fmtX } from '@/lib/money';
import { findOpportunities } from '@/lib/opportunities';
import { orderBudgetRow, productBudgetRows, storeEconomics, type PlannerProduct } from '@/lib/planner';
import { VIABILITY_LABEL, type GlobalCost, type Targets } from '@/lib/global-costs';
import type { Order, ProfitOptions } from '@/lib/orders';
import type { CampaignPoint } from '@/lib/dashboard';
import { Card } from '@/components/ui/card';
import { Notice } from '@/components/ui/input';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';

interface Props {
  currency: string; orders: Order[]; from: string; to: string; opt: ProfitOptions; adSpend: number; attributedValue: number; attributedPurchases: number;
  products: PlannerProduct[]; globals: GlobalCost[]; targets: Targets; byCampaign: CampaignPoint[]; needsMigration: boolean;
}
const th = 'p-2 text-left text-xs uppercase text-brown';

export function PlannerPanel(p: Props) {
  const { href } = useProject();
  const [tab, setTab] = useState<'product' | 'campaign'>('product');
  const m = (n: number | null) => fmt(n, p.currency);
  const inRange = useMemo(() => p.orders.filter((o) => o.order_date >= p.from && o.order_date <= p.to), [p.orders, p.from, p.to]);
  const s = useMemo(() => storeEconomics(inRange, p.opt, p.adSpend, p.attributedValue, p.attributedPurchases), [inRange, p.opt, p.adSpend, p.attributedValue, p.attributedPurchases]);
  const prodRows = useMemo(() => productBudgetRows(p.products, p.globals, p.targets), [p.products, p.globals, p.targets]);
  const campRows = useMemo(() => {
    const all = [orderBudgetRow('All orders (whole store)', null, inRange, p.targets, p.opt, p.adSpend > 0 ? p.adSpend : null, 'No ad spend recorded in this period.')];
    for (const c of p.byCampaign) {
      const os = inRange.filter((o) => o.campaign_id === c.id);
      if (os.length === 0 && c.spend === 0) continue;
      all.push(orderBudgetRow(c.name, c.id, os, p.targets, p.opt, c.spend > 0 ? c.spend : null, 'No ad spend recorded for this campaign in this period.'));
    }
    return all;
  }, [inRange, p.byCampaign, p.targets, p.opt, p.adSpend]);
  const opps = useMemo(() => findOpportunities({
    products: prodRows, orders: inRange, campaignRows: campRows.filter((r) => r.id), campaignProfit: p.byCampaign.map((c) => ({ id: c.id, name: c.name, spend: c.spend, profit: c.profit, sales: c.sales })),
    targets: p.targets, fmt: m,
  }), [prodRows, inRange, campRows, p.byCampaign, p.targets]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = s.funnel;

  return (
    <div className="space-y-4">
      <h2 className="font-medium">Store-level profitability</h2>
      <p className="text-xs text-charcoal/60">Calculated from your actual orders in the selected period, not from an average of product prices. Cancelled orders are never revenue.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label="Average order value" value={m(s.aov)} help="Collected revenue ÷ successful sales (delivered and collected)." />
        <Metric label="Total variable costs" value={m(s.totalVariableCosts)} help="Product cost plus delivery, packaging, COD, provisions and every other recorded order cost." />
        <Metric label="Total contribution profit" value={m(s.profit.contribution)} tone={s.profit.contribution < 0 ? 'bad' : undefined} help="Revenue − variable costs, before advertising." />
        <Metric label="Avg contribution per order" value={m(s.avgContribution)} help="Contribution profit ÷ successful sales." />
        <Metric label="Blended break-even ROAS" value={s.blendedBreakevenRoas === null ? (s.profit.sales === 0 ? '—' : 'Not Profitable') : fmtX(s.blendedBreakevenRoas)} help="Total revenue ÷ total contribution profit, from all actual orders." />
        <Metric label="Actual ROAS" value={fmtX(s.actualRoas)} help={`Collected revenue ÷ ad spend. Meta-attributed: ${fmtX(s.attributedRoas)}`} />
        <Metric label="Actual CPA" value={m(s.actualCpa)} help={`Ad spend ÷ successful sales. Meta-attributed CPA: ${m(s.attributedCpa)}`} />
        <Metric label="Profit after ads" value={m(s.profitAfterAds)} tone={s.profitAfterAds < 0 ? 'bad' : s.profitAfterAds > 0 ? 'good' : undefined} help="Contribution profit − ad spend." />
      </div>
      <Card className="text-sm">
        <p className="mb-1 text-xs uppercase text-brown">Order status in this period</p>
        <p>Placed {f.placed} · Confirmed {f.confirmed} · Delivered {f.delivered} · Collected (counted as sales) {f.collected} · Cancelled {f.cancelled} · Refunded {s.refunded} · Returned {f.returned} · RTO {f.rto}</p>
        <p className="mt-1 text-xs text-charcoal/60">Expected-return provisions are added only to successful sales that have no real refund, and are dropped once a real refund or return cost is recorded, so a return is never counted twice.</p>
      </Card>

      <div className="flex items-baseline justify-between">
        <h2 className="font-medium">Advertising Budget Planner</h2>
        <div role="tablist" className="flex gap-1 text-sm">
          {(['product', 'campaign'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-md border px-3 py-1 ${tab === t ? 'border-brown bg-brown text-cream' : 'border-champagne'}`}>{t === 'product' ? 'By product' : 'By campaign'}</button>
          ))}
        </div>
      </div>
      {p.needsMigration && <Notice kind="error">Global store costs and targets need migration 0010. Until it is run, targets are zero and global costs are off.</Notice>}
      {tab === 'product' ? (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="border-b border-champagne"><tr>{['Product', 'Price', 'Variable cost', 'Profit before ads', 'Break-even ROAS', 'Break-even CPA', 'Target CPA', 'Daily test budget'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>{prodRows.map((r) => {
              const e = r.economics;
              return (
                <tr key={r.id} className="border-b border-champagne/60 last:border-0">
                  <td className="p-2">{r.name}{r.costsMissing && <span className="ml-1 text-xs text-red-800">(add costs: profit overstated)</span>}</td>
                  <td className="p-2">{m(r.price)}</td><td className="p-2">{m(e.totalVariableCost)}</td><td className="p-2">{m(e.profitBeforeAds)}</td>
                  <td className="p-2">{e.breakevenRoas === null ? <span className="text-red-800">Not Profitable</span> : fmtX(e.breakevenRoas)}</td>
                  <td className="p-2">{e.breakevenCpa === null ? '—' : m(e.breakevenCpa)}</td>
                  <td className="p-2">{e.targetCpa === null ? <span className="text-red-800">{VIABILITY_LABEL[e.viability]}</span> : m(e.targetCpa)}</td>
                  <td className="p-2">{e.budgetLow === null ? '—' : `${m(e.budgetLow)} – ${m(e.budgetHigh)}`}</td>
                </tr>
              );
            })}</tbody>
          </table>
          {prodRows.length === 0 && <p className="p-3 text-sm text-charcoal/60">No active products yet.</p>}
          <p className="p-2 text-xs text-charcoal/60">Per-order costs (packaging, COD fee) are shown for a single-item order. Break-even CPA is the most you can pay per order and still break even; target CPA also leaves your desired profit ({m(p.targets.profitPerOrder)} per order{p.targets.marginPct ? `, or ${p.targets.marginPct}% margin` : ''}). Edit targets in <Link className="underline" href={href('/settings')}>Project settings</Link>.</p>
        </Card>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[980px] text-sm">
            <thead className="border-b border-champagne"><tr>{['Campaign', 'Sales', 'AOV', 'Avg profit / order', 'Blended break-even ROAS', 'Target CPA', 'Daily test budget', 'Actual CPA'].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>{campRows.map((r) => (
              <tr key={r.scope} className="border-b border-champagne/60 align-top last:border-0">
                <td className="p-2">{r.scope}{r.notes.map((n) => <p key={n} className="mt-1 max-w-xs text-xs text-charcoal/60">{n}</p>)}</td>
                <td className="p-2">{r.sales}</td><td className="p-2">{m(r.aov)}</td><td className="p-2">{m(r.avgContribution)}</td>
                <td className="p-2">{r.breakevenRoas === null ? (r.sales ? <span className="text-red-800">Not Profitable</span> : '—') : fmtX(r.breakevenRoas)}</td>
                <td className="p-2">{m(r.targetCpa)}</td><td className="p-2">{r.budgetLow === null ? '—' : `${m(r.budgetLow)} – ${m(r.budgetHigh)}`}</td>
                <td className={`p-2 ${r.overBreakeven ? 'text-red-800' : ''}`}>{m(r.actualCpa)}{r.overBreakeven && ' (above break-even)'}</td>
              </tr>))}</tbody>
          </table>
          <p className="p-2 text-xs text-charcoal/60">Uses real orders tagged to each campaign (tag them on Orders & Returns). Ad spend comes from the results you recorded; nothing is estimated. Meta Ads is not connected yet, so spend is only what you entered manually.</p>
        </Card>
      )}

      <h2 className="font-medium">Opportunities</h2>
      <p className="text-xs text-charcoal/60">Rule-based analysis of your own numbers (no outside AI model, nothing invented). Each finding shows the data behind it; an impact figure appears only when it can be calculated from real data.</p>
      {opps.length === 0 ? <Card><p className="text-sm text-charcoal/60">Not enough data for findings yet. Add product costs and record some orders.</p></Card> : (
        <div className="grid gap-3 lg:grid-cols-2">
          {opps.map((o) => (
            <Card key={o.id} className="space-y-1 text-sm">
              <p className="font-medium text-brown">{o.title}</p>
              <ul className="list-disc pl-5 text-charcoal/80">{o.facts.map((x) => <li key={x}>{x}</li>)}</ul>
              <p><span className="font-medium">Why:</span> {o.reasoning}</p>
              <p><span className="font-medium">Do this:</span> {o.action}</p>
              {o.impact && <p><span className="font-medium">Estimated impact:</span> {m(o.impact.amount)} <span className="text-xs text-charcoal/60">({o.impact.basis})</span></p>}
              {o.dataLimits && <p className="text-xs text-charcoal/60">{o.dataLimits}</p>}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
