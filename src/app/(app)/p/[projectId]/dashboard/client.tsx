'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { blended } from '@/lib/calc';
import { buildDashboard } from '@/lib/dashboard';
import { presetRange, type Preset } from '@/lib/dates';
import { downloadCsv } from '@/lib/download';
import { fmt, fmtPct, fmtX } from '@/lib/money';
import type { Order } from '@/lib/orders';
import type { MetricRow } from '@/lib/rollup';
import type { Ad, AdSet, Campaign } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Notice } from '@/components/ui/input';
import { DateFilter } from '@/components/date-filter';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';
import { PlannerPanel } from './planner-panel';
import { CustomerIntelligence } from './customer-intelligence';
import type { DashTouch } from '@/lib/attribution/load-touches';
import type { ProductWithCosts } from '@/lib/load';
import type { GlobalCost, Targets } from '@/lib/global-costs';

interface Props { products: ProductWithCosts[]; globals: GlobalCost[]; targets: Targets; needsMigration: boolean; currency: string; campaigns: Campaign[]; adSets: AdSet[]; ads: Ad[]; metrics: MetricRow[]; orders: Order[]; channels: Record<string, string>; touches: DashTouch[]; error: string | null }
const C = { revenue: '#B5835A', spend: '#C9807A', profit: '#6E9C74', roas: '#6B7FA3', attributed: '#A58BB8' };
const OPT = { countShipping: true, writeOffReturnedCost: false };
const tip = { contentStyle: { background: 'rgb(var(--c-cream))', border: '1px solid rgb(var(--c-champagne))', borderRadius: 6, fontSize: 12 }, labelStyle: { color: 'rgb(var(--c-charcoal))' } };
const axis = { tick: { fill: 'currentColor', fontSize: 11 }, stroke: 'currentColor', strokeOpacity: 0.3 };

export function DashboardClient({ products, globals, targets, needsMigration, currency, campaigns, adSets, ads, metrics, orders, channels, touches, error }: Props) {
  const { project, href } = useProject();
  const [preset, setPreset] = useState<Preset>('last30');
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => { setRange(presetRange('last30', new Date(), project.timezone)); }, [project.timezone]); // client-side; "today" follows the project's time zone

  const pick = (p: Preset) => { setPreset(p); if (p !== 'custom') setRange(presetRange(p, new Date(), project.timezone)); };
  const d = useMemo(() => range ? buildDashboard(orders, metrics, { campaigns, adSets, ads }, range.from, range.to, OPT) : null, [range, orders, metrics, campaigns, adSets, ads]);
  if (!range || !d) return <p className="text-sm text-charcoal/60">Loading…</p>;

  const { total: p, att } = d;
  const b = blended(p.revenueBase, p.contribution, p.sales, att.spend);
  const attCpa = att.purchases > 0 ? att.spend / att.purchases : null;
  const realCpa = p.sales > 0 ? att.spend / p.sales : null;
  const headroom = b.roas !== null && b.breakevenRoas !== null ? b.roas - b.breakevenRoas : null;
  const invalid = range.to < range.from;
  const short = (s: string) => s.slice(5);
  const money = (v: unknown) => fmt(typeof v === 'number' ? v : null, currency);
  const xfmt = (v: unknown) => fmtX(typeof v === 'number' ? v : null);
  const daily = d.daily.map((x) => ({ ...x, label: short(x.date) }));
  const camps = d.byCampaign.filter((c) => c.spend > 0 || c.revenue > 0);

  const exportDaily = () => downloadCsv(`andaza-daily-${range.from}-to-${range.to}.csv`,
    ['date', 'collected_revenue', 'ad_spend', 'orders_placed', 'successful_sales', 'real_roas', 'attributed_roas', 'net_profit_after_ads'],
    d.daily.map((x) => [x.date, x.revenue, x.spend, x.orders, x.sales, x.roas, x.attributedRoas, x.profit]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-serif text-2xl text-brown">Dashboard</h1>
        <Button variant="outline" onClick={exportDaily} disabled={invalid}><Download size={16} />Export daily CSV</Button>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      <DateFilter preset={preset} from={range.from} to={range.to} onPreset={pick} onCustom={(from, to) => setRange({ from, to })} />
      {invalid && <Notice kind="error">The end date is before the start date.</Notice>}
      {!invalid && orders.length === 0 && metrics.length === 0 && <Notice kind="ok">No data yet. Add products and costs, then record ad results and orders. You can also load clearly marked sample data in Settings to see how this dashboard looks.</Notice>}
      {!invalid && d.orderCount === 0 && att.spend > 0 && <Notice kind="error">Ad spend was recorded in this period but there are no orders, so revenue is zero and profit shows as a loss. Add the orders from Orders &amp; Returns.</Notice>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Metric label="Total revenue" value={fmt(p.revenueBase, currency)} help="Collected revenue from successful sales, after discounts and refunds, plus shipping charged." />
        <Metric label="Ad spend" value={fmt(att.spend, currency)} help="Meta-reported spend." />
        <Metric label="Total orders" value={String(d.orderCount)} help={`${p.sales} successful sales (delivered + collected)`} />
        <Metric label="AOV" value={fmt(b.aov, currency)} help="Collected revenue ÷ successful sales." />
        <Metric label="Actual ROAS" value={fmtX(b.roas)} help={`Collected revenue ÷ spend. Meta-attributed: ${att.spend > 0 ? fmtX(att.value / att.spend) : '—'}`} />
        <Metric label="Breakeven ROAS" value={b.breakevenRoas === null ? (p.sales === 0 ? '—' : 'Not viable') : fmtX(b.breakevenRoas)} help="Collected revenue ÷ contribution before ads (actual orders)." />
        <Metric label="Net profit after ads" value={fmt(p.netProfit, currency)} tone={p.netProfit < 0 ? 'bad' : p.netProfit > 0 ? 'good' : undefined} help="Contribution before ads − ad spend." />
        <Metric label="Net profit margin" value={fmtPct(p.netMarginPct)} help="Net profit ÷ collected revenue." />
        <Metric label="Avg CPA" value={fmt(realCpa, currency)} help={`Spend ÷ successful sales. Meta-attributed CPA: ${fmt(attCpa, currency)}`} />
        <Metric label="Return on Ad Spend Margin" value={headroom === null ? '—' : `${headroom >= 0 ? '+' : ''}${headroom.toFixed(2)}x`} tone={headroom === null ? undefined : headroom < 0 ? 'bad' : 'good'} help="Actual ROAS minus breakeven ROAS. Above 0 means you are beating breakeven." />
      </div>
      <p className="text-xs text-charcoal/60">Figures use actual orders: only delivered + collected orders count as revenue, and shipping charged counts as revenue. Change these rules or scope by campaign on <Link className="underline" href={href('/profitability-reports')}>Profitability Reports</Link>. Ad spend is Meta-reported; attribution windows can change recent days.</p>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Revenue vs advertising spend">
          <ComposedChart data={daily}><CartesianGrid strokeOpacity={0.15} /><XAxis dataKey="label" {...axis} /><YAxis {...axis} width={56} /><Tooltip {...tip} formatter={money} /><Legend />
            <Bar dataKey="revenue" name="Collected revenue" fill={C.revenue} /><Bar dataKey="spend" name="Ad spend" fill={C.spend} /></ComposedChart>
        </ChartCard>
        <ChartCard title="Daily ROAS trend (blank = no spend that day)">
          <LineChart data={daily}><CartesianGrid strokeOpacity={0.15} /><XAxis dataKey="label" {...axis} /><YAxis {...axis} width={40} />
            <Tooltip {...tip} formatter={xfmt} /><Legend />
            {b.breakevenRoas !== null && <ReferenceLine y={b.breakevenRoas} stroke={C.spend} strokeDasharray="4 4" label={{ value: 'Breakeven', fill: 'currentColor', fontSize: 10 }} />}
            <Line type="monotone" dataKey="roas" name="Actual ROAS" stroke={C.roas} dot={false} connectNulls={false} /><Line type="monotone" dataKey="attributedRoas" name="Meta-attributed" stroke={C.attributed} dot={false} strokeDasharray="3 3" connectNulls={false} /></LineChart>
        </ChartCard>
        <ChartCard title="Daily orders">
          <BarChart data={daily}><CartesianGrid strokeOpacity={0.15} /><XAxis dataKey="label" {...axis} /><YAxis allowDecimals={false} {...axis} width={32} /><Tooltip {...tip} /><Legend />
            <Bar dataKey="orders" name="Orders placed" fill={C.revenue} /><Bar dataKey="sales" name="Successful sales" fill={C.profit} /></BarChart>
        </ChartCard>
        <ChartCard title="Profit trend (net profit after ads, by day)">
          <LineChart data={daily}><CartesianGrid strokeOpacity={0.15} /><XAxis dataKey="label" {...axis} /><YAxis {...axis} width={56} /><Tooltip {...tip} formatter={money} /><ReferenceLine y={0} stroke="currentColor" strokeOpacity={0.4} />
            <Line type="monotone" dataKey="profit" name="Net profit" stroke={C.profit} dot={false} /></LineChart>
        </ChartCard>
      </div>

      <PlannerPanel currency={currency} orders={orders} from={range.from} to={range.to} opt={OPT} adSpend={att.spend} attributedValue={att.value} attributedPurchases={att.purchases}
        products={products} globals={globals} targets={targets} byCampaign={d.byCampaign} needsMigration={needsMigration} />

      <CustomerIntelligence orders={orders} from={range.from} to={range.to} opt={OPT} adSpend={att.spend} currency={currency} channels={channels} touches={touches} />

      <h2 className="font-medium">Campaign performance comparison</h2>
      {camps.length === 0 ? <Card><p className="text-sm text-charcoal/60">No campaign spend or tagged orders in this period.</p></Card> : (
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Spend vs collected revenue by campaign">
            <BarChart data={camps}><CartesianGrid strokeOpacity={0.15} /><XAxis dataKey="name" {...axis} /><YAxis {...axis} width={56} /><Tooltip {...tip} formatter={money} /><Legend />
              <Bar dataKey="spend" name="Ad spend" fill={C.spend} /><Bar dataKey="revenue" name="Collected revenue" fill={C.revenue} /></BarChart>
          </ChartCard>
          <Card className="overflow-x-auto p-0">
            <table className="w-full min-w-[520px] text-sm"><thead className="border-b border-champagne text-left text-xs uppercase text-brown"><tr>{['Campaign', 'Spend', 'Revenue', 'Actual ROAS', 'Attributed', 'Net profit'].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
              <tbody>{camps.map((c) => (
                <tr key={c.id} className="border-b border-champagne/60 last:border-0"><td className="p-2"><Link className="underline" href={href(`/campaigns/${c.id}`)}>{c.name}</Link></td><td className="p-2">{fmt(c.spend, currency)}</td><td className="p-2">{fmt(c.revenue, currency)}</td>
                  <td className="p-2">{fmtX(c.roas)}</td><td className="p-2">{fmtX(c.attributedRoas)}</td><td className={`p-2 ${c.profit < 0 ? 'text-red-800' : ''}`}>{fmt(c.profit, currency)}</td></tr>))}</tbody></table>
            <p className="p-2 text-xs text-charcoal/60">Revenue and profit here use only orders tagged with the campaign.</p>
          </Card>
        </div>
      )}
    </div>
  );
}

function ChartCard({ title, children }: { title: string; children: React.ReactElement }) {
  return (
    <Card>
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      <div className="h-64 w-full text-charcoal/70" role="img" aria-label={title}><ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer></div>
    </Card>
  );
}
