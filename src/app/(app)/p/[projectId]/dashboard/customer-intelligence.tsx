'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { customerIntelligence } from '@/lib/crm/intelligence';
import { messageRevenue } from '@/lib/attribution/dashboard';
import type { DashTouch } from '@/lib/attribution/load-touches';
import { LIFECYCLE_LABEL } from '@/lib/crm/metrics';
import { fmt, fmtPct } from '@/lib/money';
import type { Order, ProfitOptions } from '@/lib/orders';
import { Card } from '@/components/ui/card';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';

const tip = { contentStyle: { background: 'rgb(var(--c-cream))', border: '1px solid rgb(var(--c-champagne))', borderRadius: 6, fontSize: 12 }, labelStyle: { color: 'rgb(var(--c-charcoal))' } };
const axis = { tick: { fill: 'currentColor', fontSize: 11 }, stroke: 'currentColor', strokeOpacity: 0.3 };
const tag = (t: 'Observed' | 'Estimated' | 'Attributed') => <span className="ml-1 rounded-full bg-champagne/60 px-1.5 py-0.5 align-middle text-[10px] font-normal normal-case text-charcoal/70">{t}</span>;

/** Customer Intelligence: the same date range, project and currency as the rest of the dashboard. Revenue and profit come from the shared profit engine. */
export function CustomerIntelligence({ orders, from, to, opt, adSpend, currency, channels, touches }: { orders: Order[]; from: string; to: string; opt: ProfitOptions; adSpend: number; currency: string; channels: Record<string, string>; touches: DashTouch[] }) {
  const { href } = useProject();
  const linkedAny = useMemo(() => orders.some((o) => o.customer_id), [orders]);
  const r = useMemo(() => customerIntelligence(orders, { from, to }, opt, adSpend, channels), [orders, from, to, opt, adSpend, channels]);
  const msg = useMemo(() => messageRevenue(orders, touches, { from, to }, opt), [orders, touches, from, to, opt]);
  const trend = useMemo(() => r.trend.map((t) => ({ ...t, label: t.month })), [r.trend]);

  if (!linkedAny) return (
    <section className="space-y-2"><h2 className="font-medium">Customer intelligence</h2>
      <Card><p className="text-sm text-charcoal/70">No orders are linked to customers yet. Run the 0012 database update, then use <strong>Full re-sync</strong> on <Link className="underline" href={href('/integrations')}>Integrations</Link>: Andaza will build your customer list and fill this section in.</p></Card></section>);

  return (
    <section className="space-y-3">
      <div><h2 className="font-medium">Customer intelligence</h2>
        <p className="text-xs text-charcoal/60">Same date range as above. Only delivered and paid orders count. {r.coverage !== null && <>{fmtPct(r.coverage * 100)} of this period's successful sales belong to a known customer{r.coverage < 0.95 ? '; the rest have no buyer details (manual or older orders), so customer figures are understated' : ''}.</>}</p></div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label="Customers" value={String(r.totalCustomers)} help="Have bought at least once, up to the end of this period." />
        <Metric label="New customers" value={String(r.newCustomers)} help="First successful purchase falls in this period." />
        <Metric label="Returning customers" value={String(r.returningCustomers)} help="Bought in this period and had bought before." />
        <Metric label="Repeat purchase rate" value={r.repeatRate === null ? '–' : fmtPct(r.repeatRate * 100)} help="Customers with 2+ purchases ÷ customers with 1+. All time." />
        <Metric label="Customer revenue" value={fmt(r.customerRevenue, currency)} help="Net revenue from known customers in this period." />
        <Metric label="Customer profit" value={fmt(r.customerProfit, currency)} tone={r.customerProfit < 0 ? 'bad' : undefined} help="After product and order costs, before ad spend." />
        <Metric label="Avg customer order" value={r.aov === null ? '–' : fmt(r.aov, currency)} help="Customer revenue ÷ their successful orders." />
        <Metric label="Lifetime value" value={r.lifetimeValue === null ? '–' : fmt(r.lifetimeValue, currency)} help={<>Average net revenue per customer so far{tag('Observed')}. Not a forecast.</>} />
        <Metric label="Customer acquisition cost" value={r.cac === null ? '–' : fmt(r.cac, currency)} help={<>All ad spend in this period ÷ new customers{tag('Estimated')}. Spend that did not bring a new buyer is included.</>} />
        <Metric label="Lifetime profit" value={r.lifetimeProfit === null ? '–' : fmt(r.lifetimeProfit, currency)} help="Average profit per customer so far, before ad spend." />
        <Metric label="New customer revenue" value={fmt(r.newRevenue, currency)} help="Revenue from customers on their first purchase." />
        <Metric label="Returning customer revenue" value={fmt(r.returningRevenue, currency)} help="Revenue from repeat purchases." />
        <Metric label="Email campaign revenue" value={fmt(msg.email.revenue, currency)} help={<>Orders that followed a tracked click on an email campaign or automation link{tag('Attributed')}. Net of refunds. {msg.email.orders} order{msg.email.orders === 1 ? '' : 's'}.</>} />
        <Metric label="WhatsApp campaign revenue" value={fmt(msg.whatsapp.revenue, currency)} help={<>Orders that followed a tracked click on a WhatsApp campaign or automation link{tag('Attributed')}. Net of refunds. {msg.whatsapp.orders} order{msg.whatsapp.orders === 1 ? '' : 's'}.</>} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="overflow-x-auto p-0"><h3 className="p-3 pb-1 text-sm font-medium">Revenue by customer type</h3>
          {r.bySegment.length === 0 ? <p className="p-3 text-sm text-charcoal/60">No customer purchases in this period.</p> : (
            <table className="w-full min-w-[320px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-2">Type (at period end)</th><th className="p-2 text-right">Customers</th><th className="p-2 text-right">Revenue</th></tr></thead>
              <tbody>{r.bySegment.map((s) => <tr key={s.segment} className="border-b border-champagne/60 last:border-0"><td className="p-2">{LIFECYCLE_LABEL[s.segment]}</td><td className="p-2 text-right">{s.customers}</td><td className="p-2 text-right">{fmt(s.revenue, currency)}</td></tr>)}</tbody></table>)}
          <p className="p-3 pt-1 text-xs text-charcoal/60">Build your own groups under <Link className="underline" href={href('/customers/segments')}>Segments</Link>.</p></Card>
        <Card className="overflow-x-auto p-0"><h3 className="p-3 pb-1 text-sm font-medium">Revenue by acquisition channel</h3>
          {r.byChannel.every((c) => c.channel === 'Not tracked') ? <p className="p-3 text-sm text-charcoal/60">No channel data yet. It fills in once <Link className="underline" href={href('/tracking')}>website tracking</Link> is installed and new customers buy from a tracked visit.</p> : (
            <table className="w-full min-w-[320px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-2">Source of first tracked visit</th><th className="p-2 text-right">Customers</th><th className="p-2 text-right">Revenue</th></tr></thead>
              <tbody>{r.byChannel.map((c) => <tr key={c.channel} className="border-b border-champagne/60 last:border-0"><td className="p-2">{c.channel}</td><td className="p-2 text-right">{c.customers}</td><td className="p-2 text-right">{fmt(c.revenue, currency)}</td></tr>)}</tbody></table>)}
          <p className="p-3 pt-1 text-xs text-charcoal/60">Observed from the browser that placed the first order. Customers who bought before tracking started show as Not tracked.</p></Card>
        <Card><h3 className="mb-2 text-sm font-medium">Refunds and cancellations by month</h3>
          <div className="h-56 w-full text-charcoal/70" role="img" aria-label="Refunds, cancelled and returned orders by month"><ResponsiveContainer width="100%" height="100%">
            <BarChart data={trend}><CartesianGrid strokeOpacity={0.15} /><XAxis dataKey="label" {...axis} /><YAxis yAxisId="n" allowDecimals={false} {...axis} width={32} /><YAxis yAxisId="m" orientation="right" {...axis} width={56} /><Tooltip {...tip} /><Legend />
              <Bar yAxisId="n" dataKey="cancelled" name="Cancelled orders" fill="#C9807A" /><Bar yAxisId="n" dataKey="returned" name="Returned / RTO" fill="#A58BB8" /><Bar yAxisId="m" dataKey="refunds" name={`Refunds (${currency})`} fill="#B5835A" /></BarChart></ResponsiveContainer></div></Card>
      </div>
      <p className="text-xs text-charcoal/60">Campaign revenue counts only orders with a tracked click on a campaign link, each order once. {msg.influenced.orders > 0 && <>A further {msg.influenced.orders} order{msg.influenced.orders === 1 ? '' : 's'} ({fmt(msg.influenced.revenue, currency)}) followed a delivered message without a tracked click; that is an estimate and is not counted above. </>}See <Link className="underline" href={href('/campaign-analytics')}>Campaign analytics</Link> for each campaign. Nothing here is estimated unless it is marked.</p>
    </section>
  );
}
