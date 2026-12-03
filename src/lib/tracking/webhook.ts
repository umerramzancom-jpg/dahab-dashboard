// WooCommerce webhook helpers (pure). Woo signs the raw request body with HMAC-SHA256 (base64) using the secret we gave it.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { hashOrderKey, ORDER_KEY_RE } from './validate.ts';

export function signatureFor(raw: string, secret: string): string { return createHmac('sha256', secret).update(raw, 'utf8').digest('base64'); }
export function verifySignature(raw: string, header: string | null, secret: string): boolean {
  if (!header || !secret) return false;
  const a = Buffer.from(signatureFor(raw, secret)), b = Buffer.from(header.trim());
  return a.length === b.length && timingSafeEqual(a, b);
}

const iso = (v: unknown): string | null => { if (typeof v !== 'string' || !v) return null; const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : v + 'Z'); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

/** The authoritative journey events for an order, with ids that never change, so a repeated delivery adds nothing. */
export function orderEvents(raw: Record<string, unknown>): Record<string, unknown>[] {
  const id = String(raw.id ?? '');
  if (!/^\d{1,18}$/.test(id)) return [];
  const key = typeof raw.order_key === 'string' && ORDER_KEY_RE.test(raw.order_key) ? hashOrderKey(raw.order_key) : undefined;
  const status = String(raw.status ?? '');
  const created = iso(raw.date_created_gmt) ?? iso(raw.date_created);
  const modified = iso(raw.date_modified_gmt) ?? created;
  const base = { order_id: id, key_hash: key };
  const out: Record<string, unknown>[] = [];
  if (!['trash', 'auto-draft', 'draft', 'checkout-draft'].includes(status)) out.push({ ...base, event_id: `wh:${id}:placed`, type: 'order_placed', ts: created, cart_value: raw.total });
  if (status === 'completed') out.push({ ...base, event_id: `wh:${id}:completed`, type: 'order_completed', ts: iso(raw.date_completed_gmt) ?? modified, cart_value: raw.total });
  if (status === 'cancelled' || status === 'failed') out.push({ ...base, event_id: `wh:${id}:cancelled`, type: 'order_cancelled', ts: modified });
  if (Array.isArray(raw.refunds)) for (const r of raw.refunds as Record<string, unknown>[]) {
    const rid = String(r?.id ?? ''); if (!/^\d{1,18}$/.test(rid)) continue;
    out.push({ order_id: id, event_id: `wh:${id}:refund:${rid}`, type: 'refund_issued', ts: modified, cart_value: String(r.total ?? '').replace(/^-/, '') || undefined });
  }
  return out;
}
