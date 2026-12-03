// Which order emails does a WooCommerce order (as delivered by a webhook) call for? Pure. Each email has a fixed key, so the same order event can never send twice,
// and old orders are never emailed: only things that happened in the last 48 hours count.
import { fmt } from '../money.ts';

export const TX_EVENTS = [
  { event: 'order_received', label: 'Order received', hint: 'Sent when a new order arrives.' },
  { event: 'order_processing', label: 'Order processing', hint: 'Sent when the order moves to Processing.' },
  { event: 'order_completed', label: 'Order completed', hint: 'Sent when the order is marked Completed.' },
  { event: 'order_cancelled', label: 'Order cancelled', hint: 'Sent when the order is Cancelled.' },
  { event: 'refund_issued', label: 'Refund issued', hint: 'Sent for each new refund on an order.' },
  { event: 'shipping_update', label: 'Shipping update', hint: 'Sent when the order moves to a shipped status (for example a custom "Shipped" status).' },
] as const;
export type TxEvent = (typeof TX_EVENTS)[number]['event'];
export interface TxEmail { event: TxEvent; key: string; to: string; phone: string; customerName: string; vars: Record<string, string> }
const WINDOW_MS = 48 * 3600_000;
const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
const gmt = (v: unknown): number | null => { if (typeof v !== 'string' || !v) return null; const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : v + 'Z'); return Number.isFinite(t) ? t : null; };
const label = (s: string) => { const t = s.replace(/^wc-/, '').replace(/[-_]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };

export function txEmailsFor(o: Record<string, unknown>, ctx: { storeName: string; currency: string; cartUrl: string; now: number }): TxEmail[] { return txEventsFor(o, ctx, true); }
/** The order events that call for a customer message. Email needs an address; WhatsApp passes requireEmail = false and uses `phone`. */
export interface OrderSummary { id: string; to: string; phone: string; status: string; vars: Record<string, string>; createdMs: number | null; modifiedMs: number | null; completedMs: number | null; name: string; refundIds: string[]; refundVars: Record<string, Record<string, string>> }
/** The facts about a WooCommerce order that messages and automations need. Pure. Returns null when the order has no usable id. */
export function orderSummary(o: Record<string, unknown>, ctx: { storeName: string; currency: string; cartUrl: string }): OrderSummary | null {
  const id = String(o.id ?? ''); if (!/^\d{1,18}$/.test(id)) return null;
  const billing = (o.billing && typeof o.billing === 'object' ? o.billing : {}) as Record<string, unknown>;
  const to = String(billing.email ?? '').trim();
  const status = String(o.status ?? '').replace(/^wc-/, '');
  const created = gmt(o.date_created_gmt), modified = gmt(o.date_modified_gmt) ?? created, completed = gmt(o.date_completed_gmt) ?? modified;
  const name = [billing.first_name, billing.last_name].map((x) => String(x ?? '').trim()).filter(Boolean).join(' ') || 'there';
  const items = Array.isArray(o.line_items) ? (o.line_items as Record<string, unknown>[]) : [];
  const first = String(items[0]?.name ?? '').trim();
  const product = first ? (items.length > 1 ? `${first} and ${items.length - 1} more` : first) : '';
  const total = Number(o.total);
  const vars: Record<string, string> = { customer_name: name, customer_email: to, order_id: String(o.number ?? id), order_total: Number.isFinite(total) ? fmt(total, ctx.currency) : '', order_status: label(status), store_name: ctx.storeName, product_name: product, cart_url: ctx.cartUrl };
  const refundIds: string[] = [], refundVars: Record<string, Record<string, string>> = {};
  if (Array.isArray(o.refunds)) for (const r of o.refunds as Record<string, unknown>[]) {
    const rid = String(r?.id ?? ''); if (!/^\d{1,18}$/.test(rid)) continue;
    const amt = Math.abs(Number(r.total)); refundIds.push(rid); refundVars[rid] = { refund_amount: Number.isFinite(amt) ? fmt(amt, ctx.currency) : '' };
  }
  return { id, to, phone: String(billing.phone ?? ''), status, vars, createdMs: created, modifiedMs: modified, completedMs: completed, name, refundIds, refundVars };
}
export function txEventsFor(o: Record<string, unknown>, ctx: { storeName: string; currency: string; cartUrl: string; now: number }, requireEmail: boolean): TxEmail[] {
  const id = String(o.id ?? ''); if (!/^\d{1,18}$/.test(id)) return [];
  const billing = (o.billing && typeof o.billing === 'object' ? o.billing : {}) as Record<string, unknown>;
  const to = String(billing.email ?? '').trim();
  if (requireEmail && (!EMAIL.test(to) || to.length > 320)) return [];
  const status = String(o.status ?? '').replace(/^wc-/, '');
  const created = gmt(o.date_created_gmt), modified = gmt(o.date_modified_gmt) ?? created, completed = gmt(o.date_completed_gmt) ?? modified;
  const recent = (t: number | null) => t !== null && ctx.now - t <= WINDOW_MS && ctx.now - t >= -3600_000;
  const name = [billing.first_name, billing.last_name].map((x) => String(x ?? '').trim()).filter(Boolean).join(' ') || 'there';
  const items = Array.isArray(o.line_items) ? (o.line_items as Record<string, unknown>[]) : [];
  const first = String(items[0]?.name ?? '').trim();
  const product = first ? (items.length > 1 ? `${first} and ${items.length - 1} more` : first) : '';
  const total = Number(o.total);
  const base: Record<string, string> = { customer_name: name, customer_email: to, order_id: String(o.number ?? id), order_total: Number.isFinite(total) ? fmt(total, ctx.currency) : '', order_status: label(status), store_name: ctx.storeName, product_name: product, cart_url: ctx.cartUrl };
  const out: TxEmail[] = [];
  const add = (event: TxEvent, key: string, extra: Record<string, string> = {}) => out.push({ event, key: `tx:${id}:${key}`, to, phone: String(billing.phone ?? ''), customerName: name, vars: { ...base, ...extra } });
  const dead = ['cancelled', 'failed', 'trash', 'auto-draft', 'draft', 'checkout-draft', 'refunded'].includes(status);
  if (!dead && recent(created)) add('order_received', 'order_received');
  if (status === 'processing' && recent(modified)) add('order_processing', 'order_processing');
  if (status === 'completed' && recent(completed)) add('order_completed', 'order_completed');
  if (status === 'cancelled' && recent(modified)) add('order_cancelled', 'order_cancelled');
  if (/ship|dispatch|out-for-delivery/.test(status) && recent(modified)) add('shipping_update', `shipping_update:${status}`);
  if (Array.isArray(o.refunds) && recent(modified)) for (const r of o.refunds as Record<string, unknown>[]) {
    const rid = String(r?.id ?? ''); if (!/^\d{1,18}$/.test(rid)) continue;
    const amt = Math.abs(Number(r.total));
    add('refund_issued', `refund_issued:${rid}`, { refund_amount: Number.isFinite(amt) ? fmt(amt, ctx.currency) : '' });
  }
  return out;
}
