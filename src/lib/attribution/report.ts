// Campaign analytics (pure). One row per campaign or automation. Each order is counted once, in exactly one row, because it has one attribution record.
//   Attributed orders: a tracked click on the campaign's link came before the order.      (evidence)
//   Influenced orders: a message was delivered shortly before the order, no tracked click. (shown separately, never added to attributed)
// Only successful sales count (delivered and paid, as everywhere in Andaza). Revenue is net of refunds; profit is contribution before ad spend, from the shared profit engine.
import { isSale, profit, type Order, type ProfitOptions } from '../orders.ts';

export type Kind = 'email_campaign' | 'whatsapp_campaign' | 'automation';
export interface Source { kind: Kind; id: string; name: string; channel: 'email' | 'whatsapp' | 'mixed'; segment: string | null }
export interface MsgStat { channel: 'email' | 'whatsapp'; campaign_id: string | null; automation_id: string | null; total: number; sent: number; delivered: number; failed: number; skipped: number; opened: number; clicked: number }
export interface Touch { order_id: string; level: 'attributed' | 'influenced'; channel: 'email' | 'whatsapp'; source_kind: Kind; email_campaign_id: string | null; whatsapp_campaign_id: string | null; automation_id: string | null }
export interface Filters { channel?: 'email' | 'whatsapp' | null; kind?: Kind | null; segment?: string | null }
export interface Row {
  key: string; kind: Kind; id: string; name: string; channel: string; segment: string | null;
  messages: number; sent: number; delivered: number; failed: number; skipped: number; opened: number; clicked: number;
  openRate: number | null; clickRate: number | null; conversionRate: number | null;
  attributedOrders: number; attributedRevenue: number; attributedProfit: number; influencedOrders: number; influencedRevenue: number; pendingOrders: number;
}
export interface Report { rows: Row[]; totals: Omit<Row, 'key' | 'kind' | 'id' | 'name' | 'channel' | 'segment'>; unattributedOrders: number; unattributedRevenue: number; allOrders: number }

const keyOf = (kind: Kind, id: string) => `${kind}:${id}`;
const touchKey = (t: Touch) => (t.source_kind === 'email_campaign' ? keyOf('email_campaign', t.email_campaign_id ?? '') : t.source_kind === 'whatsapp_campaign' ? keyOf('whatsapp_campaign', t.whatsapp_campaign_id ?? '') : keyOf('automation', t.automation_id ?? ''));
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

export function buildReport(sources: Source[], stats: MsgStat[], touches: Touch[], orders: Order[], opt: ProfitOptions, f: Filters = {}): Report {
  const byOrder = new Map(orders.map((o) => [o.id, o]));
  const map = new Map<string, Row>();
  const row = (s: Source): Row => { const k = keyOf(s.kind, s.id); let r = map.get(k);
    if (!r) { r = { key: k, kind: s.kind, id: s.id, name: s.name, channel: s.channel, segment: s.segment, messages: 0, sent: 0, delivered: 0, failed: 0, skipped: 0, opened: 0, clicked: 0, openRate: null, clickRate: null, conversionRate: null, attributedOrders: 0, attributedRevenue: 0, attributedProfit: 0, influencedOrders: 0, influencedRevenue: 0, pendingOrders: 0 }; map.set(k, r); }
    return r; };
  const src = new Map(sources.map((s) => [keyOf(s.kind, s.id), s]));
  const wanted = (s: Source) => (!f.kind || s.kind === f.kind) && (!f.segment || s.segment === f.segment) && (!f.channel || s.channel === f.channel || s.channel === 'mixed');
  const emailDelivered = new Map<string, number>();   // only email reports clicks: the click rate is clicks ÷ delivered emails, and unknown (not zero) for WhatsApp

  for (const st of stats) {
    const kind: Kind = st.automation_id ? 'automation' : st.channel === 'email' ? 'email_campaign' : 'whatsapp_campaign', id = st.automation_id ?? st.campaign_id; if (!id) continue;
    const s = src.get(keyOf(kind, id)); if (!s || !wanted(s) || (f.channel && f.channel !== st.channel)) continue;
    const r = row(s); r.messages += st.total; r.sent += st.sent; r.delivered += st.delivered; r.failed += st.failed; r.skipped += st.skipped; r.opened += st.opened; r.clicked += st.clicked;
    if (st.channel === 'email') emailDelivered.set(r.key, (emailDelivered.get(r.key) ?? 0) + st.delivered);
  }
  const counted = new Set<string>();
  let unattributed = 0, unattributedRev = 0;
  const touched = new Set(touches.map((t) => t.order_id));
  for (const t of touches) {
    const o = byOrder.get(t.order_id), s = src.get(touchKey(t)); if (!o || !s || counted.has(t.order_id)) continue;     // an order is counted once, ever
    if (!wanted(s) || (f.channel && f.channel !== t.channel)) continue;
    counted.add(t.order_id);
    const r = row(s);
    if (!isSale(o)) { if (o.status !== 'cancelled' && o.status !== 'returned' && o.status !== 'rto') r.pendingOrders++; continue; }
    const p = profit([o], opt, 0);
    if (t.level === 'attributed') { r.attributedOrders++; r.attributedRevenue += p.revenueBase; r.attributedProfit += p.contribution; } else { r.influencedOrders++; r.influencedRevenue += p.revenueBase; }
  }
  for (const o of orders) if (isSale(o) && !touched.has(o.id)) { unattributed++; unattributedRev += profit([o], opt, 0).revenueBase; }

  const rows = [...map.values()].map((r) => ({ ...r, openRate: ratio(r.opened, r.delivered), clickRate: emailDelivered.has(r.key) ? ratio(r.clicked, emailDelivered.get(r.key)!) : null, conversionRate: ratio(r.attributedOrders, r.delivered) }))
    .sort((a, b) => b.attributedRevenue - a.attributedRevenue || b.sent - a.sent || a.name.localeCompare(b.name));
  const sum = (k: keyof Row) => rows.reduce((s, r) => s + (r[k] as number), 0);
  const delivered = sum('delivered'), emailDel = [...emailDelivered.values()].reduce((s, n) => s + n, 0);
  const totals = { messages: sum('messages'), sent: sum('sent'), delivered, failed: sum('failed'), skipped: sum('skipped'), opened: sum('opened'), clicked: sum('clicked'),
    openRate: ratio(sum('opened'), delivered), clickRate: ratio(rows.filter((r) => emailDelivered.has(r.key)).reduce((s, r) => s + r.clicked, 0), emailDel), conversionRate: ratio(sum('attributedOrders'), delivered),
    attributedOrders: sum('attributedOrders'), attributedRevenue: sum('attributedRevenue'), attributedProfit: sum('attributedProfit'), influencedOrders: sum('influencedOrders'), influencedRevenue: sum('influencedRevenue'), pendingOrders: sum('pendingOrders') };
  return { rows, totals, unattributedOrders: unattributed, unattributedRevenue: unattributedRev, allOrders: orders.filter(isSale).length };
}
