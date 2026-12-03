// Customer journey helpers (pure; tested in tests/crm.test.ts). Browser events are CLAIMS from a script on the store's website; order and money events come from signed webhooks.
import { fmt } from '../money.ts';
import type { Order } from '../orders.ts';

export interface JourneyEvent {
  id: string; event_id: string; type: string; source: 'browser' | 'webhook'; visitor_id: string | null; session_id: string | null; occurred_at: string;
  page_url: string | null; landing_url: string | null; referrer: string | null; product_id: string | null; product_name: string | null; price: number | string | null; quantity: number | null;
  cart_value: number | string | null; order_external_id: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; fbclid: string | null;
}
export const JOURNEY_COLS = 'id,event_id,type,source,visitor_id,session_id,occurred_at,page_url,landing_url,referrer,product_id,product_name,price,quantity,cart_value,order_external_id,utm_source,utm_medium,utm_campaign,fbclid';

const host = (u: string | null) => { try { return u ? new URL(u).hostname.replace(/^www\./, '') : ''; } catch { return ''; } };
/** Where a visit came from, in plain words: campaign tags first, then a Meta click, then the referring website, otherwise direct. */
export function trafficSource(e: Pick<JourneyEvent, 'utm_source' | 'utm_medium' | 'utm_campaign' | 'fbclid' | 'referrer'>): string {
  const tags = [e.utm_source, e.utm_medium, e.utm_campaign].filter(Boolean).join(' / ');
  if (tags) return tags;
  if (e.fbclid) return 'Meta ad click';
  const h = host(e.referrer);
  return h ? `Link from ${h}` : 'Direct visit (no referrer)';
}
const pageName = (u: string | null) => { try { const p = u ? new URL(u).pathname : ''; return p === '/' || !p ? 'the home page' : p.replace(/\/$/, ''); } catch { return 'a page'; } };

/** One line for the timeline, or null when the event is not shown on its own (page views are summarised; orders and refunds come from the order list). */
export function describeEvent(e: JourneyEvent, currency: string): string | null {
  const product = e.product_name || (e.product_id ? `product ${e.product_id}` : 'a product');
  const money = (v: number | string | null) => (v === null || v === '' || !Number.isFinite(Number(v)) ? '' : ` (${fmt(Number(v), currency)})`);
  switch (e.type) {
    case 'product_view': return `Viewed ${product}${money(e.price)}`;
    case 'add_to_cart': return `Added ${product} to the cart${e.quantity && e.quantity > 1 ? ` × ${e.quantity}` : ''}`;
    case 'remove_from_cart': return `Removed ${product} from the cart`;
    case 'checkout_started': return `Started checkout${money(e.cart_value)}`;
    case 'checkout_abandoned': return `Left checkout without buying${money(e.cart_value)}`;
    default: return null;
  }
}

export interface JourneySummary { firstVisit: string | null; firstSource: string | null; pageViews: number; sessions: number; productViews: number; addToCart: number; checkouts: number; abandoned: number }
export function summarizeJourney(events: JourneyEvent[]): JourneySummary {
  const browser = events.filter((e) => e.source === 'browser').sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  const first = browser[0] ?? null;
  const n = (t: string) => browser.filter((e) => e.type === t).length;
  return { firstVisit: first?.occurred_at ?? null, firstSource: first ? trafficSource(first) : null, pageViews: n('page_view'), sessions: new Set(browser.map((e) => e.session_id).filter(Boolean)).size,
    productViews: n('product_view'), addToCart: n('add_to_cart'), checkouts: n('checkout_started'), abandoned: n('checkout_abandoned') };
}

/** Customers who started checkout after their latest order (or never ordered) and have not bought since. Date-level: a checkout on the same day as an order counts as part of that order. */
export function abandonedIds(events: { customer_id: string | null; type: string; occurred_at: string }[], orders: Order[]): Set<string> {
  const last = new Map<string, string>();
  for (const o of orders) if (o.customer_id && o.status !== 'cancelled' && (last.get(o.customer_id) ?? '') < o.order_date) last.set(o.customer_id, o.order_date);
  const out = new Set<string>();
  for (const e of events) {
    if (!e.customer_id || (e.type !== 'checkout_started' && e.type !== 'checkout_abandoned')) continue;
    const l = last.get(e.customer_id);
    if (!l || e.occurred_at.slice(0, 10) > l) out.add(e.customer_id);
  }
  return out;
}
