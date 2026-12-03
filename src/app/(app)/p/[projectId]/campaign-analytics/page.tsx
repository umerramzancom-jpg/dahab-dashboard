import Link from 'next/link';
import { loadProject } from '@/lib/load';
import { loadCampaignAnalytics } from '@/lib/attribution/load';
import type { Kind } from '@/lib/attribution/report';
import { addDays, localISO } from '@/lib/dates';
import { fmt, fmtPct } from '@/lib/money';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/input';
import { Metric } from '@/components/metric';

export const metadata = { title: 'Campaign analytics' };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const KIND_LABEL: Record<Kind, string> = { email_campaign: 'Email campaign', whatsapp_campaign: 'WhatsApp campaign', automation: 'Automation' };
const SELECT = 'h-10 rounded-md border border-champagne bg-cream px-2 text-sm';
const pct = (n: number | null) => (n === null ? '–' : fmtPct(n * 100));

export default async function CampaignAnalyticsPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { projectId } = await params, q = await searchParams;
  const { project } = await loadProject(projectId);
  const tz = project.timezone || 'UTC', today = localISO(new Date(), tz);
  const to = ISO.test(q.to ?? '') ? q.to! : today, from = ISO.test(q.from ?? '') ? q.from! : addDays(to, -29);
  const channel = q.channel === 'email' || q.channel === 'whatsapp' ? q.channel : null;
  const kind = q.kind === 'email_campaign' || q.kind === 'whatsapp_campaign' || q.kind === 'automation' ? (q.kind as Kind) : null;
  const { report: r, segments, needsMigration, error } = await loadCampaignAnalytics(projectId, from <= to ? { from, to } : { from: to, to: from }, { channel, kind, segment: q.segment || null }, tz);
  const cur = project.currency;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div><h1 className="font-serif text-3xl text-brown">Campaign analytics</h1>
        <p className="mt-1 max-w-2xl text-sm text-charcoal/70">Email and WhatsApp campaigns and automations side by side: what was sent, what arrived, and which orders can be traced back to them.</p></div>
      <form method="get" className="flex flex-wrap items-end gap-3 rounded-lg border border-champagne p-3 text-sm">
        <label className="block"><span className="mb-1 block text-xs text-charcoal/70">From</span><input type="date" name="from" defaultValue={from} className={SELECT} /></label>
        <label className="block"><span className="mb-1 block text-xs text-charcoal/70">To</span><input type="date" name="to" defaultValue={to} className={SELECT} /></label>
        <label className="block"><span className="mb-1 block text-xs text-charcoal/70">Channel</span><select name="channel" defaultValue={channel ?? ''} className={SELECT}><option value="">All</option><option value="email">Email</option><option value="whatsapp">WhatsApp</option></select></label>
        <label className="block"><span className="mb-1 block text-xs text-charcoal/70">Type</span><select name="kind" defaultValue={kind ?? ''} className={SELECT}><option value="">All</option>{(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></label>
        <label className="block"><span className="mb-1 block text-xs text-charcoal/70">Customer segment</span><select name="segment" defaultValue={q.segment ?? ''} className={SELECT}><option value="">All</option>{segments.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}</select></label>
        <button className="h-10 rounded-md bg-brown px-4 text-cream">Apply</button>
        <p className="w-full text-xs text-charcoal/60">Store: {project.name}. Dates are in {tz}. The segment filter matches the audience a campaign was sent to, or the segment an automation starts from.</p>
      </form>
      {error && <Notice kind="error">{error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0018_attribution.sql</strong> in the Supabase SQL editor (after 0012 to 0017), then reload this page.</Notice>}

      {r && (<>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <Metric label="Campaigns and automations" value={String(r.rows.length)} help="With messages or orders in this period." />
          <Metric label="Messages sent" value={String(r.totals.sent)} help="Accepted by the email or WhatsApp provider." />
          <Metric label="Delivered" value={String(r.totals.delivered)} help="Confirmed delivered by the provider." />
          <Metric label="Failed" value={String(r.totals.failed)} tone={r.totals.failed > 0 ? 'warn' : undefined} help="Failed, bounced or marked as spam. Skipped messages (no consent) are shown separately in the table." />
          <Metric label="Open rate" value={pct(r.totals.openRate)} help="Email: opened ÷ delivered (privacy features inflate this). WhatsApp: read ÷ delivered." />
          <Metric label="Click rate" value={pct(r.totals.clickRate)} help="Email only: clicked ÷ delivered. WhatsApp does not report clicks." />
          <Metric label="Attributed orders" value={String(r.totals.attributedOrders)} help="Successful orders that followed a tracked click on a campaign link." />
          <Metric label="Attributed revenue" value={fmt(r.totals.attributedRevenue, cur)} help="Net of refunds. Only delivered and paid orders." />
          <Metric label="Attributed profit" value={fmt(r.totals.attributedProfit, cur)} tone={r.totals.attributedProfit < 0 ? 'bad' : undefined} help="After product and order costs, before ad spend. Same engine as the dashboard." />
          <Metric label="Conversion rate" value={pct(r.totals.conversionRate)} help="Attributed orders ÷ delivered messages." />
        </div>

        <Card className="overflow-x-auto p-0">
          {r.rows.length === 0 ? <EmptyState title="Nothing in this period">No messages were sent and no orders were attributed for these filters. Try a wider date range.</EmptyState> : (
            <table className="w-full min-w-[980px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr>
              <th className="p-3">Name</th><th className="p-3">Type</th><th className="p-3 text-right">Sent</th><th className="p-3 text-right">Delivered</th><th className="p-3 text-right">Failed</th><th className="p-3 text-right">Skipped</th><th className="p-3 text-right">Opened</th><th className="p-3 text-right">Clicked</th>
              <th className="p-3 text-right">Orders</th><th className="p-3 text-right">Revenue</th><th className="p-3 text-right">Profit</th><th className="p-3 text-right">Also influenced</th></tr></thead>
              <tbody>{r.rows.map((x) => (
                <tr key={x.key} className="border-b border-champagne/60 last:border-0"><td className="p-3 font-medium">{x.name}</td><td className="p-3">{KIND_LABEL[x.kind]}{x.channel !== 'mixed' ? '' : ' (email and WhatsApp)'}</td>
                  <td className="p-3 text-right">{x.sent}</td><td className="p-3 text-right">{x.delivered}</td><td className={`p-3 text-right ${x.failed ? 'text-red-800' : ''}`}>{x.failed}</td><td className="p-3 text-right">{x.skipped}</td>
                  <td className="p-3 text-right">{x.opened} <span className="text-xs text-charcoal/60">{pct(x.openRate)}</span></td><td className="p-3 text-right">{x.clickRate === null ? '–' : <>{x.clicked} <span className="text-xs text-charcoal/60">{pct(x.clickRate)}</span></>}</td>
                  <td className="p-3 text-right">{x.attributedOrders}{x.pendingOrders > 0 && <span className="block text-xs text-charcoal/60">{x.pendingOrders} not delivered yet</span>}</td><td className="p-3 text-right">{fmt(x.attributedRevenue, cur)}</td>
                  <td className={`p-3 text-right ${x.attributedProfit < 0 ? 'text-red-800' : ''}`}>{fmt(x.attributedProfit, cur)}</td>
                  <td className="p-3 text-right text-charcoal/70">{x.influencedOrders > 0 ? `${x.influencedOrders} (${fmt(x.influencedRevenue, cur)})` : '–'}</td></tr>))}</tbody></table>)}
        </Card>
        <p className="text-sm text-charcoal/80"><strong>{r.unattributedOrders}</strong> of {r.allOrders} successful orders in this period ({fmt(r.unattributedRevenue, cur)}) have no campaign source. They are not guessed into a channel. See <Link className="underline" href={`/p/${projectId}/dashboard`}>the dashboard</Link> for total revenue and profit.</p>

        <Card className="space-y-2 p-4 text-sm"><h2 className="font-medium">How to read these numbers</h2>
          <ul className="list-disc space-y-1 pl-5 text-charcoal/80">
            <li><strong>Attributed</strong> means observed: the customer clicked a link in that message (we add <code>utm_campaign</code> to your store links), then ordered within 7 days. The latest click wins. This is evidence, but only a lower bound.</li>
            <li><strong>Also influenced</strong> means a message was delivered up to 3 days before the order and there was no tracked click. It is an estimate, kept separate and never added to Orders or Revenue.</li>
            <li>Each order is counted once, for one campaign and one channel, so totals never double-count.</li>
            <li>Clicks are only seen when website tracking is installed and the visitor allowed it, and when the buyer can be recognised from a verified order. Clicks from another device, or links without your store address, are not seen.</li>
            <li>WhatsApp messages only carry a trackable link if the template variable you fill in is a link to your store (for example <code>{'{{cart_url}}'}</code>). Template buttons are not tagged.</li>
            <li>Revenue is net of refunds and counts delivered, paid orders only. Profit is before ad spend. Ad revenue is reported separately by Meta and is not added here.</li></ul></Card>
      </>)}
    </div>);
}
