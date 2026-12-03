// Order attribution. Each order gets at most one source:
//   attributed  a tracked click on a campaign link (utm_source=andaza) by the same customer, in the 7 days before the order. The latest click wins.
//   influenced  no click, but a promotional message from a campaign or automation was delivered in the 3 days before the order. The latest message wins.
//   none        anything else stays unattributed. Nothing is guessed.
// Tracked clicks need the website tracker and visitor consent, so attribution is a lower bound. Revenue and profit are never stored here:
// reports read them from the order itself, so refunds and cost changes are always reflected.
import type { SupabaseClient } from '@supabase/supabase-js';
import { parseCampaignValue, type TagKind } from './utm.ts';

export const CLICK_WINDOW_DAYS = 7, EXPOSURE_WINDOW_DAYS = 3, LOOKBACK_DAYS = 14;
const DAY = 86_400_000;
export interface Source { kind: TagKind; id: string; channel: 'email' | 'whatsapp' }
export interface Click extends Source { at: number }
export interface Exposure extends Source { at: number }
export interface Decision extends Source { level: 'attributed' | 'influenced'; touchAt: number; evidence: string }

export function decide(orderAt: number, clicks: Click[], exposures: Exposure[]): Decision | null {
  const click = clicks.filter((c) => c.at <= orderAt && c.at >= orderAt - CLICK_WINDOW_DAYS * DAY).sort((a, b) => b.at - a.at)[0];
  if (click) return { level: 'attributed', kind: click.kind, id: click.id, channel: click.channel, touchAt: click.at, evidence: `Visited from a ${click.channel} campaign link ${Math.max(0, Math.round((orderAt - click.at) / 60000))} min before the order` };
  const ex = exposures.filter((e) => e.at <= orderAt && e.at >= orderAt - EXPOSURE_WINDOW_DAYS * DAY).sort((a, b) => b.at - a.at)[0];
  if (ex) return { level: 'influenced', kind: ex.kind, id: ex.id, channel: ex.channel, touchAt: ex.at, evidence: `A ${ex.channel} message was delivered ${Math.max(0, Math.round((orderAt - ex.at) / 3600000))} h before the order; no tracked click` };
  return null;
}

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const ms = (s: string | null | undefined) => (s ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z') : NaN);

/** Attributes the recent WooCommerce orders of one store. Safe to run any number of times. */
export async function attributeProject(admin: SupabaseClient, projectId: string, now = Date.now(), lookbackDays = LOOKBACK_DAYS): Promise<{ checked: number; recorded: number }> {
  const since = new Date(now - lookbackDays * DAY).toISOString();
  const { data: os } = await admin.from('orders').select('id,customer_id,order_date,created_at,external_id').eq('project_id', projectId).eq('source', 'woocommerce').not('customer_id', 'is', null).gte('created_at', since).limit(2000);
  // an imported old order has a recent created_at but an old order date: it is history, not a fresh sale
  const orders = ((os ?? []) as { id: string; customer_id: string; order_date: string; created_at: string; external_id: string | null }[]).filter((o) => Math.abs(Date.parse(o.created_at) - Date.parse(o.order_date + 'T12:00:00Z')) <= 2 * DAY);
  if (!orders.length) return { checked: 0, recorded: 0 };
  const { data: done } = await admin.from('attribution_touchpoints').select('order_id,level').in('order_id', orders.map((o) => o.id));
  const final = new Set(((done ?? []) as { order_id: string; level: string }[]).filter((x) => x.level === 'attributed').map((x) => x.order_id));
  const todo = orders.filter((o) => !final.has(o.id));
  if (!todo.length) return { checked: 0, recorded: 0 };
  const customers = [...new Set(todo.map((o) => o.customer_id))];

  // when the order happened: the store's own order time when tracking saw it, otherwise when Andaza received it
  const placed = new Map<string, number>();
  for (const part of chunk(todo.map((o) => o.external_id).filter(Boolean) as string[], 200)) {
    const { data } = await admin.from('tracking_events').select('order_external_id,occurred_at').eq('project_id', projectId).eq('type', 'order_placed').in('order_external_id', part);
    for (const e of (data ?? []) as { order_external_id: string; occurred_at: string }[]) { const t = Date.parse(e.occurred_at); if (!placed.has(e.order_external_id) || t < placed.get(e.order_external_id)!) placed.set(e.order_external_id, t); }
  }
  const orderAt = (o: { external_id: string | null; created_at: string }) => (o.external_id && placed.get(o.external_id)) || Date.parse(o.created_at);
  const from = new Date(now - (lookbackDays + CLICK_WINDOW_DAYS + 1) * DAY).toISOString();

  const clicks = new Map<string, Click[]>(), exposures = new Map<string, Exposure[]>(), raw: { customer: string; kind: TagKind; id: string; at: number; medium: string }[] = [];
  for (const part of chunk(customers, 150)) {
    const { data: links } = await admin.from('visitor_links').select('visitor_id,customer_id').eq('project_id', projectId).in('customer_id', part);
    const byVisitor = new Map(((links ?? []) as { visitor_id: string; customer_id: string }[]).map((l) => [l.visitor_id, l.customer_id]));
    const cols = 'customer_id,visitor_id,utm_campaign,utm_medium,occurred_at';
    const [a, b] = await Promise.all([
      admin.from('tracking_events').select(cols).eq('project_id', projectId).eq('utm_source', 'andaza').gte('occurred_at', from).in('customer_id', part).limit(5000),
      byVisitor.size ? admin.from('tracking_events').select(cols).eq('project_id', projectId).eq('utm_source', 'andaza').gte('occurred_at', from).in('visitor_id', [...byVisitor.keys()]).limit(5000) : Promise.resolve({ data: [] })]);
    for (const e of [...((a.data ?? []) as Row[]), ...((b.data ?? []) as Row[])]) {
      const p = parseCampaignValue(e.utm_campaign), cust = e.customer_id ?? (e.visitor_id ? byVisitor.get(e.visitor_id) : undefined);
      if (p && cust) raw.push({ customer: cust, kind: p.kind, id: p.id, at: Date.parse(e.occurred_at), medium: e.utm_medium ?? '' });
    }
    const [m, w] = await Promise.all([
      admin.from('message_logs').select('customer_id,campaign_id,automation_id,sent_at').eq('project_id', projectId).eq('kind', 'promotional').in('status', ['sent', 'delivered']).gte('sent_at', from).in('customer_id', part).limit(5000),
      admin.from('whatsapp_messages').select('customer_id,campaign_id,automation_id,sent_at').eq('project_id', projectId).eq('direction', 'out').eq('kind', 'promotional').in('status', ['sent', 'delivered', 'read']).gte('sent_at', from).in('customer_id', part).limit(5000)]);
    const add = (rows: unknown, channel: 'email' | 'whatsapp') => { for (const r of (rows ?? []) as { customer_id: string; campaign_id: string | null; automation_id: string | null; sent_at: string | null }[]) {
      const at = ms(r.sent_at); if (!Number.isFinite(at)) continue;
      const src: Source | null = r.automation_id ? { kind: 'automation', id: r.automation_id, channel } : r.campaign_id ? { kind: channel === 'email' ? 'email_campaign' : 'whatsapp_campaign', id: r.campaign_id, channel } : null;
      if (src) exposures.set(r.customer_id, [...(exposures.get(r.customer_id) ?? []), { ...src, at }]); } };
    add(m.data, 'email'); add(w.data, 'whatsapp');
  }
  // a link tag is public text: only accept campaigns and automations that really belong to this store
  const valid = new Set<string>();
  for (const [table, kind] of [['email_campaigns', 'email_campaign'], ['whatsapp_campaigns', 'whatsapp_campaign'], ['automation_workflows', 'automation']] as const) {
    const ids = [...new Set(raw.filter((r) => r.kind === kind).map((r) => r.id))];
    for (const part of chunk(ids, 200)) { const { data } = await admin.from(table).select('id').eq('project_id', projectId).in('id', part); for (const r of (data ?? []) as { id: string }[]) valid.add(kind + r.id); }
  }
  for (const r of raw) {
    if (!valid.has(r.kind + r.id)) continue;
    const channel: 'email' | 'whatsapp' = r.kind === 'email_campaign' ? 'email' : r.kind === 'whatsapp_campaign' ? 'whatsapp' : r.medium === 'whatsapp' ? 'whatsapp' : 'email';
    clicks.set(r.customer, [...(clicks.get(r.customer) ?? []), { kind: r.kind, id: r.id, channel, at: r.at }]);
  }

  let recorded = 0;
  for (const o of todo) {
    const at = orderAt(o); if (!Number.isFinite(at)) continue;
    const d = decide(at, clicks.get(o.customer_id) ?? [], exposures.get(o.customer_id) ?? []);
    if (!d) continue;
    const { error } = await admin.rpc('attribution_record', { p_project: projectId, p_order: o.id, p_level: d.level, p_channel: d.channel, p_kind: d.kind,
      p_email_campaign: d.kind === 'email_campaign' ? d.id : null, p_wa_campaign: d.kind === 'whatsapp_campaign' ? d.id : null, p_automation: d.kind === 'automation' ? d.id : null,
      p_touch: new Date(d.touchAt).toISOString(), p_order_at: new Date(at).toISOString(), p_evidence: d.evidence });
    if (!error) recorded++;
  }
  return { checked: todo.length, recorded };
}
type Row = { customer_id: string | null; visitor_id: string | null; utm_campaign: string | null; utm_medium: string | null; occurred_at: string };
