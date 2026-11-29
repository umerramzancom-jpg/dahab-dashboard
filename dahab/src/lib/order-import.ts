import { ORDER_STATUSES, PAYMENT_STATUSES, productUnitCost } from './orders.ts';

export interface ImportProduct { id: string; name: string; sku: string | null; selling_price: number; costs: { cost_key: string; basis: string; value: number }[] }
export interface ImportContext { products: ImportProduct[]; campaigns: { id: string; name: string }[] }
export interface ParsedOrder {
  order: { order_ref: string; order_date: string; customer_ref: string; campaign_id: string; discount: number; shipping_charged: number; status: string; payment_status: string; refund_amount: number };
  items: { product_id: string; product_name: string; quantity: number; unit_price: number; unit_cost: number }[];
  costs: { type: string; amount: number }[];
}
export interface ImportIssue { line: number; ref: string; message: string }
export const REQUIRED_HEADERS = ['order_id', 'order_date', 'quantity'];
export const TEMPLATE = 'order_id,order_date,customer_ref,product_sku,product_name,quantity,unit_price,discount,shipping_charged,delivery_cost,return_cost,rto_cost,status,payment_status,refund_amount,campaign\n' +
  'PK-1001,2026-11-01,ali-k,SKU-700,,2,700,100,150,180,0,0,delivered,collected,0,\n' +
  'PK-1002,2026-11-01,sara,SKU-300,,1,300,0,150,180,0,0,rto,unpaid,0,\n';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (s: string) => ISO.test(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const numOrNull = (s: string) => (s.trim() === '' ? null : Number.isFinite(Number(s)) ? Number(s) : NaN);

/** Group rows by order_id (one row per line item), validate everything, never guess. An order with any error is excluded whole. */
export function parseOrders(records: Record<string, string>[], ctx: ImportContext) {
  const groups = new Map<string, { line: number; r: Record<string, string> }[]>();
  const errors: ImportIssue[] = [];
  const warnings: ImportIssue[] = [];
  records.forEach((r, i) => {
    const ref = (r.order_id ?? '').trim();
    if (!ref) { errors.push({ line: i + 2, ref: '', message: 'Missing order_id' }); return; }
    groups.set(ref, [...(groups.get(ref) ?? []), { line: i + 2, r }]);
  });
  const orders: ParsedOrder[] = [];
  for (const [ref, rows] of groups) {
    const errs: ImportIssue[] = [], warns: ImportIssue[] = [];
    const bad = (line: number, message: string) => errs.push({ line, ref, message });
    const first = rows[0].r, L = rows[0].line;

    // order-level fields come from the first row; later rows must not contradict them
    const orderFields = ['order_date', 'customer_ref', 'discount', 'shipping_charged', 'delivery_cost', 'return_cost', 'rto_cost', 'status', 'payment_status', 'refund_amount', 'campaign'];
    for (const { line, r } of rows.slice(1)) for (const f of orderFields) {
      const v = (r[f] ?? '').trim();
      if (v !== '' && v.toLowerCase() !== (first[f] ?? '').trim().toLowerCase() && (first[f] ?? '').trim() !== '') bad(line, `"${f}" differs from the first row of this order`);
    }
    const date = (first.order_date ?? '').trim();
    if (!realDate(date)) bad(L, `order_date "${date}" must be a real date in YYYY-MM-DD format`);
    const status = (first.status ?? '').trim().toLowerCase() || 'pending';
    if (!(ORDER_STATUSES as readonly string[]).includes(status)) bad(L, `status "${first.status}" is not one of ${ORDER_STATUSES.join(', ')}`);
    const pay = (first.payment_status ?? '').trim().toLowerCase() || 'unpaid';
    if (!(PAYMENT_STATUSES as readonly string[]).includes(pay)) bad(L, `payment_status "${first.payment_status}" is not one of ${PAYMENT_STATUSES.join(', ')}`);
    const money = (f: string) => { const v = numOrNull(first[f] ?? ''); if (v !== null && (Number.isNaN(v) || v < 0)) { bad(L, `${f} must be a number of 0 or more`); return 0; } return v ?? 0; };
    const discount = money('discount'), shipping = money('shipping_charged'), delivery = money('delivery_cost'), ret = money('return_cost'), rto = money('rto_cost'), refund = money('refund_amount');
    let campaignId = '';
    const cname = (first.campaign ?? '').trim();
    if (cname) { const c = ctx.campaigns.find((x) => x.name.toLowerCase() === cname.toLowerCase()); if (c) campaignId = c.id; else bad(L, `campaign "${cname}" not found`); }

    const items: ParsedOrder['items'] = [];
    for (const { line, r } of rows) {
      const sku = (r.product_sku ?? '').trim(), pname = (r.product_name ?? '').trim();
      const prod = (sku && ctx.products.find((p) => (p.sku ?? '').toLowerCase() === sku.toLowerCase())) || (pname && ctx.products.find((p) => p.name.toLowerCase() === pname.toLowerCase())) || null;
      if (!sku && !pname) { bad(line, 'Needs product_sku or product_name'); continue; }
      if (sku && !prod && !pname) { bad(line, `product_sku "${sku}" not found`); continue; }
      const qty = Number((r.quantity ?? '').trim());
      if (!Number.isInteger(qty) || qty < 1) { bad(line, 'quantity must be a whole number of 1 or more'); continue; }
      let price = numOrNull(r.unit_price ?? '');
      if (price === null) { if (prod) price = prod.selling_price; else { bad(line, 'unit_price is required for a product that is not in your list'); continue; } }
      if (Number.isNaN(price) || price < 0) { bad(line, 'unit_price must be a number of 0 or more'); continue; }
      if (!prod) warns.push({ line, ref, message: `"${pname}" is not in your products, so its product cost is 0 and profit will be overstated` });
      else if (prod.costs.length === 0) warns.push({ line, ref, message: `${prod.name} has no saved costs, so its product cost is 0` });
      items.push({ product_id: prod?.id ?? '', product_name: prod?.name ?? pname, quantity: qty, unit_price: price, unit_cost: prod ? productUnitCost(prod.costs, price) : 0 });
    }
    if (errs.length) { errors.push(...errs); continue; }
    warnings.push(...warns);
    orders.push({
      order: { order_ref: ref, order_date: date, customer_ref: (first.customer_ref ?? '').trim(), campaign_id: campaignId, discount, shipping_charged: shipping, status, payment_status: pay, refund_amount: refund },
      items, costs: [{ type: 'delivery', amount: delivery }, { type: 'return_shipping', amount: ret }, { type: 'rto', amount: rto }].filter((c) => c.amount > 0),
    });
  }
  return { orders, errors, warnings, totalOrders: groups.size };
}
