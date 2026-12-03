// Server-side validation of tracking requests. The browser script is public, so everything it sends is treated as an unverified claim:
// shapes and sizes are enforced, query strings are stripped from URLs (they can hold order keys or personal data), and only known fields survive.
import { createHash } from 'node:crypto';

export const EVENT_TYPES = ['page_view', 'product_view', 'add_to_cart', 'remove_from_cart', 'checkout_started', 'checkout_abandoned', 'order_placed', 'order_completed', 'order_cancelled', 'refund_issued'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
/** Event types a browser may send. Completed / cancelled / refunded come from the signed store webhook only: money events are never taken from a browser. */
export const BROWSER_TYPES: EventType[] = ['page_view', 'product_view', 'add_to_cart', 'remove_from_cart', 'checkout_started', 'checkout_abandoned', 'order_placed'];

export const SITE_KEY_RE = /^pk_[A-Za-z0-9]{24,48}$/;
const ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const MAX_EVENTS = 20;
export const MAX_BODY = 32 * 1024;

export interface CleanEvent {
  event_id: string; type: EventType; visitor_id: string | null; session_id: string | null; ts: string | null;
  url: string | null; landing: string | null; referrer: string | null;
  product_id?: string; product_name?: string; price?: string; qty?: string; cart_value?: string; order_id?: string; key_hash?: string;
  utm_source?: string; utm_medium?: string; utm_campaign?: string; fbclid?: string; fbp?: string; fbc?: string;
}

const txt = (v: unknown, max: number): string | undefined => { if (typeof v !== 'string') return undefined; const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max); return t || undefined; };
const num = (v: unknown, max: number): string | undefined => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(n) && n >= 0 && n <= max ? String(Math.round(n * 100) / 100) : undefined; };

/** Host names a store's pages may come from: the store host and its www / non-www twin. */
export function allowedHostsFor(host: string): string[] { const h = host.toLowerCase().replace(/^www\./, ''); return [h, `www.${h}`]; }
export function hostAllowed(url: string | null | undefined, hosts: string[]): boolean {
  if (!url) return false;
  try { const u = new URL(url); return (u.protocol === 'https:' || u.protocol === 'http:') && hosts.includes(u.hostname.toLowerCase()); } catch { return false; }
}
/** A page address without query string or fragment. Returns null if it is not a web address. */
export function cleanUrl(v: unknown, max = 500): string | null {
  if (typeof v !== 'string') return null;
  try { const u = new URL(v); if (u.protocol !== 'https:' && u.protocol !== 'http:') return null; return (u.origin + u.pathname).slice(0, max); } catch { return null; }
}
export const hashOrderKey = (key: string) => createHash('sha256').update(key).digest('hex');
export const ORDER_KEY_RE = /^wc_order_[A-Za-z0-9]{6,60}$/;

export function parseBody(raw: string): { key: string; events: unknown[] } | { error: string } {
  if (raw.length > MAX_BODY) return { error: 'too_large' };
  let p: unknown; try { p = JSON.parse(raw); } catch { return { error: 'invalid' }; }
  if (!p || typeof p !== 'object') return { error: 'invalid' };
  const { key, events } = p as { key?: unknown; events?: unknown };
  if (typeof key !== 'string' || !SITE_KEY_RE.test(key) || !Array.isArray(events)) return { error: 'invalid' };
  return { key, events: events.slice(0, MAX_EVENTS) };
}

/** Cleans browser events. Events that are not valid, or that claim to come from another website, are dropped (and counted by the caller). */
export function cleanBrowserEvents(events: unknown[], hosts: string[], nowMs: number): { clean: CleanEvent[]; dropped: number } {
  const clean: CleanEvent[] = []; let dropped = 0;
  for (const e of events) {
    if (!e || typeof e !== 'object') { dropped++; continue; }
    const r = e as Record<string, unknown>;
    const type = r.type as EventType;
    const url = cleanUrl(r.url);
    if (!BROWSER_TYPES.includes(type) || typeof r.event_id !== 'string' || !ID_RE.test(r.event_id) || !hostAllowed(url, hosts)) { dropped++; continue; }
    const vid = typeof r.visitor_id === 'string' && ID_RE.test(r.visitor_id) && r.visitor_id.length <= 64 ? r.visitor_id : null;
    const sid = typeof r.session_id === 'string' && ID_RE.test(r.session_id) && r.session_id.length <= 64 ? r.session_id : null;
    if (!vid) { dropped++; continue; }                                                   // an event with no visitor cannot be tied to anything
    const t = typeof r.ts === 'string' ? Date.parse(r.ts) : NaN;
    const o: CleanEvent = { event_id: r.event_id, type, visitor_id: vid, session_id: sid, ts: Number.isFinite(t) && Math.abs(t - nowMs) < 7 * 86400000 ? new Date(t).toISOString() : null,
      url, landing: cleanUrl(r.landing), referrer: cleanUrl(r.referrer) };
    if (type === 'product_view' || type === 'add_to_cart' || type === 'remove_from_cart') {
      o.product_id = txt(r.product_id, 60); o.product_name = txt(r.product_name, 200); o.price = num(r.price, 1e9); o.qty = num(r.qty, 10000);
      if (o.qty) o.qty = String(Math.max(1, Math.round(Number(o.qty))));
    }
    if (type === 'add_to_cart' || type === 'checkout_started' || type === 'checkout_abandoned') o.cart_value = num(r.cart_value, 1e10);
    if (type === 'order_placed') {
      o.order_id = typeof r.order_id === 'string' && /^\d{1,18}$/.test(r.order_id) ? r.order_id : undefined;
      if (typeof r.order_key === 'string' && ORDER_KEY_RE.test(r.order_key)) o.key_hash = hashOrderKey(r.order_key);          // the key itself is never stored
      if (!o.order_id) { dropped++; continue; }
    }
    o.utm_source = txt(r.utm_source, 120); o.utm_medium = txt(r.utm_medium, 120); o.utm_campaign = txt(r.utm_campaign, 200);
    o.fbclid = txt(r.fbclid, 300); o.fbp = txt(r.fbp, 120); o.fbc = txt(r.fbc, 300);
    clean.push(o);
  }
  return { clean, dropped };
}
