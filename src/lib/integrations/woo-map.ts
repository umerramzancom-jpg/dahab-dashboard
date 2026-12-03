// Pure mapping from WooCommerce API objects to Andaza records. No I/O, fully unit-tested.
import { localISO } from '../dates.ts';
import { DEFAULT_STATUS_MAP, FALLBACK_RULE, SKIPPED_STATUSES, effectiveStatusMap, type StatusRule, type WooConfig } from './config.ts';

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const num = (v: unknown): number | null => { const x = typeof v === 'number' ? v : parseFloat(str(v)); return Number.isFinite(x) ? x : null; };
const round2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Obj[]) : []);
const httpUrl = (v: unknown) => { const s = str(v); return /^https?:\/\/[^\s]+$/.test(s) && s.length <= 500 ? s : null; };

export interface MappedProduct { external_id: string; name: string; sku: string | null; price: number; status: 'active' | 'inactive'; category: string | null; image_url: string | null }
const cleanName = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300);

/** Simple (and grouped/external) products. Variable parents are not sellable: their variations are imported instead. */
export function mapProduct(p: Obj): MappedProduct | null {
  const id = num(p.id);
  if (id === null || str(p.type) === 'variable') return null;
  const price = num(p.price) ?? num(p.regular_price);
  const name = cleanName(str(p.name));
  if (price === null || price < 0 || !name) return null;
  return { external_id: `p:${Math.trunc(id)}`, name, sku: str(p.sku).trim() || null, price: round2(price), status: str(p.status) === 'publish' ? 'active' : 'inactive',
    category: cleanName(str(arr(p.categories)[0]?.name)) || null, image_url: httpUrl(arr(p.images)[0]?.src) };
}
export function mapVariation(parent: Obj, v: Obj): MappedProduct | null {
  const id = num(v.id);
  const price = num(v.price) ?? num(v.regular_price);
  if (id === null || price === null || price < 0) return null;
  const options = arr(v.attributes).map((a) => str(a.option).trim()).filter(Boolean);
  const base = cleanName(str(parent.name));
  const name = cleanName(options.length ? `${base} - ${options.join(' / ')}` : `${base} #${Math.trunc(id)}`);
  const img = (v.image as Obj | undefined)?.src ?? arr(parent.images)[0]?.src;
  return { external_id: `v:${Math.trunc(id)}`, name, sku: str(v.sku).trim() || null, price: round2(price),
    status: str(v.status) === 'publish' && str(parent.status) === 'publish' ? 'active' : 'inactive', category: cleanName(str(arr(parent.categories)[0]?.name)) || null, image_url: httpUrl(img) };
}

import { customerFromOrder, type CustomerBlock } from '../crm/identity.ts';
export interface MappedOrder {
  customer?: CustomerBlock;   // who bought: used by the CRM to link the order to a customer (never affects order or profit figures)
  external_id: string; number: string; date: string; customer_ref: string; discount: number; shipping_charged: number; status: string; payment_status: string; refund_amount: number; payment_method: string;
  items: { external_id: string; product_external_id: string | null; name: string; quantity: number; unit_price: number }[];
  default_costs: { type: string; amount: number }[];
  global_costs?: { type: string; amount: number }[];   // filled in by the sync from the project's global store costs
}
export type SkipReason = 'skipped_status' | 'no_items' | 'invalid';
export interface OrderMapResult { order: MappedOrder | null; skip?: SkipReason; unmappedStatus?: string }

/** Costs the store cannot know. They are applied only when the user gave a default; they follow the order's status and never override manual costs. */
export function defaultCostsFor(status: string, paymentMethod: string, d: WooConfig['default_costs']): { type: string; amount: number }[] {
  const out: { type: string; amount: number }[] = [];
  const add = (type: string, amount?: number) => { if (amount && amount > 0) out.push({ type, amount: round2(amount) }); };
  if (['shipped', 'delivered', 'returned', 'rto'].includes(status)) add('delivery', d.delivery);
  if (status === 'rto') add('rto', d.rto);
  if (status === 'returned') add('return_shipping', d.return_shipping);
  if (status === 'delivered' && paymentMethod === 'cod') add('cod_fee', d.cod_fee);
  return out;
}

export function resolveRule(wooStatus: string, map: Record<string, StatusRule>): { rule: StatusRule; unmapped: boolean } {
  const key = wooStatus.replace(/^wc-/, '');
  return map[key] ? { rule: map[key], unmapped: false } : { rule: FALLBACK_RULE, unmapped: true };
}

export function mapOrder(o: Obj, ctx: { timezone: string; config: WooConfig }): OrderMapResult {
  const id = num(o.id);
  const wooStatus = str(o.status).replace(/^wc-/, '');
  if (id === null) return { order: null, skip: 'invalid' };
  if (SKIPPED_STATUSES.includes(wooStatus)) return { order: null, skip: 'skipped_status' };
  const created = str(o.date_created_gmt);
  const when = created ? new Date(/(Z|[+-]\d\d:?\d\d)$/.test(created) ? created : `${created}Z`) : null;
  if (!when || Number.isNaN(when.getTime())) return { order: null, skip: 'invalid' };

  const lines = arr(o.line_items).map((l) => {
    const qty = Math.max(1, Math.round(num(l.quantity) ?? 1));
    const gross = num(l.subtotal) ?? num(l.total) ?? 0;
    const lineId = num(l.id);
    const variation = num(l.variation_id) ?? 0, product = num(l.product_id) ?? 0;
    return { external_id: lineId !== null ? String(Math.trunc(lineId)) : `${id}-${str(l.name)}`, product_external_id: variation > 0 ? `v:${Math.trunc(variation)}` : product > 0 ? `p:${Math.trunc(product)}` : null,
      name: cleanName(str(l.name)) || 'Item', quantity: qty, unit_price: Math.max(0, round2(gross / qty)) };
  });
  if (lines.length === 0) return { order: null, skip: 'no_items' };

  const { rule, unmapped } = resolveRule(wooStatus, effectiveStatusMap(ctx.config));
  const method = str(o.payment_method);
  const refundTotal = round2(arr(o.refunds).reduce((s, r) => s + Math.abs(num(r.total) ?? 0), 0));
  const orderTotal = num(o.total) ?? 0;
  let payment: string = rule.payment === 'auto' ? (str(o.date_paid_gmt) && method !== 'cod' ? 'collected' : 'unpaid') : rule.payment;
  if (refundTotal > 0 && payment === 'collected') payment = refundTotal >= orderTotal - 0.005 ? 'refunded' : 'partially_refunded';

  // fees paid by the customer (e.g. a COD surcharge) are revenue like shipping; a negative fee is a discount
  const feeNet = round2(arr(o.fee_lines).reduce((s, f) => s + (num(f.total) ?? 0), 0));
  const shipping = round2(Math.max(0, num(o.shipping_total) ?? 0) + Math.max(0, feeNet));
  const discount = round2(Math.max(0, num(o.discount_total) ?? 0) + Math.max(0, -feeNet));
  const customerId = num(o.customer_id) ?? 0;
  return {
    unmappedStatus: unmapped ? wooStatus : undefined,
    order: {
      external_id: String(Math.trunc(id)), number: (str(o.number) || String(Math.trunc(id))).slice(0, 60), date: localISO(when, ctx.timezone),
      customer_ref: customerId > 0 ? `woo-customer-${Math.trunc(customerId)}` : 'guest', discount, shipping_charged: shipping, status: rule.status, payment_status: payment, refund_amount: refundTotal,
      customer: customerFromOrder(o), payment_method: method, items: lines, default_costs: defaultCostsFor(rule.status, method, ctx.config.default_costs),
    },
  };
}
export { DEFAULT_STATUS_MAP };
