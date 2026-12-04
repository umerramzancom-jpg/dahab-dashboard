'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Archive, Mail, MessageCircle, Phone, X } from 'lucide-react';
import { LIFECYCLE_LABEL, type CustomerMetrics } from '@/lib/crm/metrics';
import type { Consent, CustomerRecord } from '@/lib/crm/load';
import { WaConversation } from '@/components/wa-conversation';
import type { WaMessage } from '@/lib/whatsapp/load';
import { describeEvent, summarizeJourney, type JourneyEvent } from '@/lib/crm/journey';
import { normalizePhone } from '@/lib/crm/identity';
import { isSale, itemsTotal, type Order } from '@/lib/orders';
import { fmt, fmtPct } from '@/lib/money';
import { createClient } from '@/lib/supabase/client';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { CustomerWin } from '@/lib/spin/load';
import { Input, Notice } from '@/components/ui/input';

interface Props { customer: CustomerRecord; orders: Order[]; metrics: CustomerMetrics; consentLog: { channel: string; status: string; source: string | null; created_at: string }[]; journey: JourneyEvent[]; currency: string; projectId: string; waHistory: { messages: WaMessage[]; windowOpen: boolean }; waConnected: boolean; spin: CustomerWin[] }
const SOURCES = ['Customer asked me directly', 'Opted in at checkout', 'Signed up on my website', 'Imported from my own consented list'];
const label = (c: Consent) => (c === 'subscribed' ? 'Subscribed' : c === 'unsubscribed' ? 'Unsubscribed' : 'Not asked');
const addrLine = (a: Record<string, string>) => [a.address_1, a.address_2, a.city, a.state, a.postcode, a.country].filter(Boolean).join(', ');
const SPIN_STATUS: Record<string, string> = { waiting: 'Reminder waiting', sent: 'Reminded, no order yet', recovered: 'Ordered after the reminder', converted: 'Ordered on their own', expired: 'Expired', skipped: 'Not messaged', failed: 'Reminder failed' };
const fdate = (s: string) => new Date(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const fdt = (s: string) => (s.length > 10 ? new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : fdate(s));

export function ProfileClient({ customer: c, orders, metrics: m, consentLog, journey, currency, projectId, waHistory, waConnected, spin }: Props) {
  const router = useRouter();
  const { href } = useProject();
  const toast = useToast();
  const [err, setErr] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState(''), [notes, setNotes] = useState(c.notes ?? ''), [wa, setWa] = useState(c.whatsapp_phone ?? '');
  const [ask, setAsk] = useState<{ channel: 'email' | 'whatsapp'; to: Consent } | null>(null), [source, setSource] = useState(SOURCES[0]);
  const patch = async (p: Record<string, unknown>, done: string) => {
    setErr(null);
    const { error } = await createClient().from('customers').update(p).eq('id', c.id);
    if (error) { setErr(error.message); return false; }
    toast.success(done); router.refresh(); return true;
  };
  const [addTag, adding] = usePending(async () => { const t = tagInput.trim().toLowerCase().slice(0, 40); if (!t || c.tags.includes(t)) return; if (await patch({ tags: [...c.tags, t] }, `Tag "${t}" added.`)) setTagInput(''); });
  const [saveNotes, savingNotes] = usePending(async () => { await patch({ notes: notes.trim() || null }, 'Notes saved.'); });
  const [saveWa, savingWa] = usePending(async () => {
    const v = wa.trim() ? normalizePhone(wa) : null;
    if (wa.trim() && !v) return setErr('That WhatsApp number is not valid. Include the country code, for example +92 300 1234567.');
    await patch({ whatsapp_phone: v }, 'WhatsApp number saved.');
  });
  const [archive, archiving] = usePending(async () => { await patch({ deleted_at: c.deleted_at ? null : new Date().toISOString() }, c.deleted_at ? 'Customer restored.' : 'Customer archived.'); });
  const [confirmConsent, confirming] = usePending(async () => {
    if (!ask) return;
    const k = ask.channel === 'email' ? 'email' : 'whatsapp';
    if (await patch({ [`${k}_marketing_consent`]: ask.to, [`${k}_consent_source`]: ask.to === 'subscribed' ? `owner: ${source}` : 'owner: withdrawn' }, ask.to === 'subscribed' ? 'Marketing consent recorded.' : 'Marketing stopped for this customer.')) setAsk(null);
  });

  const js = summarizeJourney(journey);
  const events = [
    ...orders.flatMap((o) => [
      { at: o.order_date, text: `Placed order ${o.order_ref} for ${fmt(itemsTotal(o) - o.discount + o.shipping_charged, currency)}` },
      ...(o.status === 'delivered' || o.status === 'returned' ? [{ at: o.order_date, text: `Order ${o.order_ref} ${o.status === 'returned' ? 'was returned' : isSale(o) ? 'delivered and paid' : 'delivered (payment not collected yet)'}` }] : []),
      ...(o.status === 'cancelled' ? [{ at: o.order_date, text: `Order ${o.order_ref} was cancelled` }] : []), ...(o.status === 'rto' ? [{ at: o.order_date, text: `Order ${o.order_ref} came back undelivered (RTO)` }] : []),
      ...(o.refund_amount > 0 ? [{ at: o.order_date, text: `Refunded ${fmt(o.refund_amount, currency)} on order ${o.order_ref}` }] : []),
    ]),
    ...journey.flatMap((e) => { const t = describeEvent(e, currency); return t ? [{ at: e.occurred_at, text: t }] : []; }),
    { at: c.created_at.slice(0, 10), text: 'Added to your customer list' },
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link href={href('/customers')} className="inline-flex items-center gap-1 text-sm text-brown hover:underline"><ArrowLeft size={14} />All customers</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="font-serif text-3xl text-brown">{c.name || c.email || c.phone || 'Unnamed customer'}</h1>
          <p className="mt-1 text-sm text-charcoal/70">{LIFECYCLE_LABEL[m.lifecycle]}{m.daysSinceLastOrder !== null && m.successfulOrders > 0 ? ` · last order ${m.daysSinceLastOrder} days ago` : ''}{c.deleted_at ? ' · archived' : ''}</p></div>
        <Button variant="outline" onClick={archive} loading={archiving}><Archive size={15} />{c.deleted_at ? 'Restore' : 'Archive'}</Button>
      </div>
      {err && <Notice kind="error">{err}</Notice>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[['Net revenue', fmt(m.netRevenue, currency), 'Delivered and paid orders, minus refunds'], ['Profit', m.successfulOrders ? fmt(m.profit, currency) : '–', m.profitMarginPct === null ? 'After product, delivery and other order costs' : `${fmtPct(m.profitMarginPct)} margin, before ad spend`],
          ['Orders', `${m.successfulOrders} / ${m.totalOrders}`, 'Successful / all'], ['Average order', m.aov === null ? '–' : fmt(m.aov, currency), 'Net revenue per successful order']].map(([t, v, h]) => (
          <Card key={t} className="space-y-1 p-4"><p className="text-xs text-charcoal/60">{t}</p><p className="font-serif text-2xl text-brown">{v}</p><p className="text-xs text-charcoal/60">{h}</p></Card>))}
      </div>

      {spin.length > 0 && (
        <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-medium">Spin and win</h2><Link href={href('/spin-wheel')} className="text-sm text-brown underline">Open Spin and win</Link></div>
          <p className="text-sm text-charcoal/80">Won {spin.length} {spin.length === 1 ? 'prize' : 'prizes'} on your wheel. {spin.some((w) => w.status === 'recovered' || w.status === 'converted') ? 'Has ordered since winning.' : 'No order since winning yet.'}</p>
          <ul className="divide-y divide-champagne/60 text-sm">{spin.map((w) => (
            <li key={w.id} className="flex flex-wrap items-start justify-between gap-2 py-2">
              <div className="min-w-0"><div className="font-medium">{w.prize_name}{w.coupon_code && <span className="ml-2 rounded bg-champagne/50 px-1.5 py-0.5 font-mono text-xs font-normal">{w.coupon_code}</span>}</div>
                <div className="text-xs text-charcoal/70">Won {fdt(w.won_at)}{w.expires_at ? ` · valid until ${fdate(w.expires_at)}` : ''}{w.reminded_at ? ` · reminded ${fdt(w.reminded_at)}` : ''}{w.reset_count ? ` · reset ${w.reset_count}×` : ''}</div>
                {w.detail && <div className="text-xs text-charcoal/60">{w.detail}</div>}</div>
              <span className="shrink-0 rounded-full bg-champagne px-2 py-0.5 text-xs">{SPIN_STATUS[w.status] ?? w.status}</span></li>))}</ul>
          <p className="text-xs text-charcoal/60">&ldquo;Ordered&rdquo; means any store order after the win. Andaza cannot see whether the code itself was used at checkout.</p>
        </Card>)}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3"><h2 className="font-medium">Overview</h2>
          <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
            <dt className="text-charcoal/60">Email</dt><dd className="break-all">{c.email ?? '–'}</dd>
            <dt className="text-charcoal/60">Phone</dt><dd>{c.phone ?? '–'}</dd>
            <dt className="text-charcoal/60">City, country</dt><dd>{[c.city, c.country].filter(Boolean).join(', ') || '–'}</dd>
            <dt className="text-charcoal/60">Billing address</dt><dd>{addrLine(c.billing) || '–'}</dd>
            <dt className="text-charcoal/60">Shipping address</dt><dd>{addrLine(c.shipping) || '–'}</dd>
            <dt className="text-charcoal/60">First order</dt><dd>{m.firstOrderDate ? fdate(m.firstOrderDate) : '–'}</dd>
            <dt className="text-charcoal/60">Last order</dt><dd>{m.lastOrderDate ? fdate(m.lastOrderDate) : '–'}</dd>
            <dt className="text-charcoal/60">Source</dt><dd>{c.source === 'woocommerce' ? 'WooCommerce store' : c.source === 'import' ? 'CSV import' : 'Added by hand'}{c.acquisition_source ? ` · ${c.acquisition_source}` : ''}</dd>
            <dt className="text-charcoal/60">Customer since</dt><dd>{fdate(c.created_at)}</dd>
          </dl></Card>
        <Card className="space-y-3"><h2 className="font-medium">Financial summary</h2>
          <dl className="grid grid-cols-[1fr_auto] gap-y-2 text-sm">
            <dt>Gross revenue (after discounts)</dt><dd>{fmt(m.grossRevenue, currency)}</dd>
            <dt>Refunds</dt><dd>{fmt(-m.refunds, currency)}</dd>
            <dt className="font-medium">Net revenue</dt><dd className="font-medium">{fmt(m.netRevenue, currency)}</dd>
            <dt>Profit before ad spend</dt><dd className={m.profit < 0 ? 'text-red-800' : ''}>{m.successfulOrders ? fmt(m.profit, currency) : '–'}</dd>
            <dt>Cancelled orders</dt><dd>{m.cancelledOrders}</dd><dt>Returned / undelivered orders</dt><dd>{m.returnedOrders}</dd><dt>Orders with a refund</dt><dd>{m.refundedOrders}</dd>
          </dl>
          <p className="text-xs text-charcoal/60"><strong>Lifetime value</strong> here is the net revenue observed so far ({fmt(m.lifetimeValue, currency)}), not a prediction. Profit counts product cost, delivery, COD, RTO, return and other costs entered on this customer's orders; advertising spend is not split per customer.</p></Card>
      </div>

      <Card className="space-y-3"><h2 className="font-medium">Marketing permission</h2>
        <p className="text-sm text-charcoal/70">Promotional messages are only ever sent to people marked <strong>Subscribed</strong>. Order updates are separate and do not need this. Customers imported from your store start as <strong>Not asked</strong>.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {([['email', 'Email', Mail, c.email_marketing_consent, c.email_consent_at, c.email_consent_source], ['whatsapp', 'WhatsApp', MessageCircle, c.whatsapp_marketing_consent, c.whatsapp_consent_at, c.whatsapp_consent_source]] as const).map(([ch, name, Icon, st, at, src]) => (
            <div key={ch} className="rounded-lg border border-champagne p-3"><div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-sm font-medium"><Icon size={15} />{name}</span><span className="text-sm">{label(st)}</span></div>
              {at && <p className="mt-1 text-xs text-charcoal/60">Since {fdate(at)}{src ? ` · ${src}` : ''}</p>}
              <div className="mt-2 flex gap-2">{st !== 'subscribed' && <Button variant="outline" className="h-9" onClick={() => setAsk({ channel: ch, to: 'subscribed' })}>Record consent</Button>}{st === 'subscribed' && <Button variant="outline" className="h-9" onClick={() => setAsk({ channel: ch, to: 'unsubscribed' })}>Stop marketing</Button>}</div></div>))}
        </div>
        {ask && (
          <div role="alertdialog" aria-label="Confirm marketing permission" className="space-y-2 rounded-lg border border-brown/40 bg-champagne/30 p-3 text-sm">
            {ask.to === 'subscribed' ? (<><p>Only record consent if this customer actually agreed to receive {ask.channel === 'email' ? 'marketing emails' : 'marketing WhatsApp messages'}. Where did they agree?</p>
              <select aria-label="Where consent was given" className="h-10 w-full rounded-md border border-champagne bg-cream px-2" value={source} onChange={(e) => setSource(e.target.value)}>{SOURCES.map((s) => <option key={s}>{s}</option>)}</select></>)
              : <p>Stop all {ask.channel === 'email' ? 'marketing emails' : 'marketing WhatsApp messages'} to this customer now?</p>}
            <div className="flex gap-2"><Button onClick={confirmConsent} loading={confirming}>{ask.to === 'subscribed' ? 'Record consent' : 'Stop marketing'}</Button><Button variant="outline" onClick={() => setAsk(null)}>Cancel</Button></div>
          </div>)}
        {consentLog.length > 0 && <details className="text-sm"><summary className="cursor-pointer text-charcoal/70">Consent history ({consentLog.length})</summary>
          <ul className="mt-2 space-y-1 text-xs text-charcoal/70">{consentLog.map((l, i) => <li key={i}>{fdate(l.created_at)}: {l.channel === 'email' ? 'Email' : 'WhatsApp'} set to {label(l.status as Consent).toLowerCase()}{l.source ? ` (${l.source})` : ''}</li>)}</ul></details>}
        <div className="flex flex-wrap items-end gap-2 border-t border-champagne pt-3"><label className="text-sm"><span className="mb-1 block text-charcoal/70">WhatsApp number</span><Input className="w-56" placeholder="+92 300 1234567" value={wa} onChange={(e) => setWa(e.target.value)} /></label>
          <Button variant="outline" onClick={saveWa} loading={savingWa}><Phone size={15} />Save number</Button></div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3"><h2 className="font-medium">Tags and notes</h2>
          <div className="flex flex-wrap gap-1.5">{c.tags.length === 0 && <span className="text-sm text-charcoal/60">No tags yet.</span>}
            {c.tags.map((t) => <span key={t} className="inline-flex items-center gap-1 rounded-full bg-champagne/60 py-0.5 pl-2.5 pr-1 text-xs">{t}<button type="button" aria-label={`Remove tag ${t}`} className="rounded-full p-0.5 hover:bg-champagne" onClick={() => patch({ tags: c.tags.filter((x) => x !== t) }, `Tag "${t}" removed.`)}><X size={12} /></button></span>)}</div>
          <div className="flex gap-2"><Input className="h-9" placeholder="Add a tag, e.g. wholesale" aria-label="New tag" value={tagInput} onChange={(e) => setTagInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addTag(); } }} /><Button variant="outline" className="h-9" onClick={addTag} loading={adding} disabled={!tagInput.trim()}>Add</Button></div>
          <textarea aria-label="Notes" value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Private notes about this customer" className="w-full rounded-md border border-champagne bg-cream px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-dusty" />
          <Button variant="outline" onClick={saveNotes} loading={savingNotes} disabled={notes === (c.notes ?? '')}>Save notes</Button></Card>
        <Card className="space-y-3"><h2 className="font-medium">Products bought</h2>
          {m.products.length === 0 ? <p className="text-sm text-charcoal/60">No delivered and paid orders yet.</p> : (
            <ul className="divide-y divide-champagne/60 text-sm">{m.products.map((p) => <li key={p.key} className="flex justify-between gap-3 py-2"><span className="min-w-0 truncate">{p.name}</span><span className="shrink-0 text-charcoal/70">{p.quantity} × · {fmt(p.revenue, currency)}</span></li>)}</ul>)}</Card>
      </div>

      <Card className="overflow-x-auto p-0"><h2 className="p-4 pb-2 font-medium">Order history</h2>
        {orders.length === 0 ? <p className="p-4 pt-0 text-sm text-charcoal/60">No orders are linked to this customer.</p> : (
          <table className="w-full min-w-[640px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-3">Order</th><th className="p-3">Date</th><th className="p-3">Items</th><th className="p-3">Status</th><th className="p-3">Payment</th><th className="p-3 text-right">Total</th><th className="p-3 text-right">Refund</th></tr></thead>
            <tbody>{orders.map((o) => <tr key={o.id} className="border-b border-champagne/60 last:border-0"><td className="p-3 font-medium">{o.order_ref}</td><td className="p-3 whitespace-nowrap">{o.order_date}</td>
              <td className="p-3">{o.items.map((i) => `${i.quantity}× ${i.product_name}`).join(', ')}</td><td className="p-3">{o.status}</td><td className="p-3">{o.payment_status.replace('_', ' ')}</td>
              <td className="p-3 text-right">{fmt(itemsTotal(o) - o.discount + o.shipping_charged, currency)}</td><td className="p-3 text-right">{o.refund_amount ? fmt(o.refund_amount, currency) : '–'}</td></tr>)}</tbody></table>)}</Card>

      <Card className="space-y-3"><h2 className="font-medium">Customer journey</h2>
        {js.firstVisit ? (
          <dl className="grid grid-cols-[10rem_1fr] gap-y-1 rounded-lg border border-champagne p-3 text-sm">
            <dt className="text-charcoal/60">First recorded visit</dt><dd>{fdt(js.firstVisit)}</dd>
            <dt className="text-charcoal/60">Traffic source</dt><dd>{js.firstSource}</dd>
            <dt className="text-charcoal/60">Activity recorded</dt><dd>{js.sessions} visit{js.sessions === 1 ? '' : 's'}, {js.pageViews} page view{js.pageViews === 1 ? '' : 's'}, {js.productViews} product view{js.productViews === 1 ? '' : 's'}, {js.addToCart} add to cart, {js.checkouts} checkout{js.checkouts === 1 ? '' : 's'} started{js.abandoned ? `, ${js.abandoned} left without buying` : ''}</dd>
          </dl>) : <p className="text-sm text-charcoal/60">No website activity is linked to this customer yet. It appears after tracking is installed and they buy from the same browser.</p>}
        <ol className="space-y-2 border-l border-champagne pl-4 text-sm">{events.map((e, i) => <li key={i} className="relative"><span aria-hidden className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-brown" /><span className="text-xs text-charcoal/60">{fdt(e.at)}</span><br />{e.text}</li>)}</ol>
        <p className="text-xs text-charcoal/60">Orders, payments and refunds come from your store. Website activity is recorded by the tracking script and is linked to this customer only when a purchase from the same browser is verified, so it never includes visits from other devices. </p></Card>

      <Card className="space-y-3"><h2 className="font-medium">WhatsApp history</h2>
        <WaConversation projectId={projectId} customerId={c.id} messages={waHistory.messages} windowOpen={waHistory.windowOpen} optedOut={c.whatsapp_marketing_consent === 'unsubscribed'} connected={waConnected} />
        <p className="text-xs text-charcoal/60">Messages sent and received through your WhatsApp Business number, with delivery status. Free replies are possible for 24 hours after the customer writes to you.</p></Card>
    </div>
  );
}
