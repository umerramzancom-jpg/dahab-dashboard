'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Download, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/client';
import { COST_TYPES, ORDER_STATUSES, PAYMENT_STATUSES, costTotal, funnel, isSale, itemsTotal, orderWarnings, productUnitCost, type Order } from '@/lib/orders';
import { parseCsv, toRecords } from '@/lib/csv';
import { downloadCsv } from '@/lib/download';
import { localISO } from '@/lib/dates';
import { parseOrders, TEMPLATE, type ParsedOrder } from '@/lib/order-import';
import { fmt } from '@/lib/money';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';
import { Result } from '@/components/toast';
import { Receipt } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { useConfirm } from '@/components/confirm';

const nn = z.string().refine((v) => v.trim() === '' || (Number.isFinite(Number(v)) && Number(v) >= 0), '0 or more');
const itemS = z.object({ productId: z.string(), name: z.string().trim().min(1, 'Name required'), qty: z.string().regex(/^[1-9]\d*$/, 'Whole number, 1+'), price: nn, cost: nn });
const orderS = z.object({
  orderRef: z.string().trim().min(1, 'Required').max(60), orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'), customerRef: z.string().trim().max(100), campaignId: z.string(),
  discount: nn, shipping: nn, status: z.enum(ORDER_STATUSES), payment: z.enum(PAYMENT_STATUSES), refund: nn,
  delivery: nn, returnShip: nn, rto: nn, codFee: nn, gatewayFee: nn, otherCost: nn,
  items: z.array(itemS).min(1, 'Add at least one item'),
});
type V = z.infer<typeof orderS>;
const n = (s: string) => (s.trim() === '' ? 0 : Number(s));
const sel = 'h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm';
const COST_FIELDS = [['delivery', 'Forward delivery cost'], ['returnShip', 'Return shipping cost'], ['rto', 'RTO cost'], ['codFee', 'COD / collection fee'], ['gatewayFee', 'Gateway fee'], ['otherCost', 'Other cost']] as const;

const toOrder = (v: V): Order => ({
  id: '', order_ref: v.orderRef, order_date: v.orderDate, customer_ref: v.customerRef || null, campaign_id: v.campaignId || null, discount: n(v.discount), shipping_charged: n(v.shipping),
  status: v.status, payment_status: v.payment, refund_amount: n(v.refund),
  items: v.items.map((i) => ({ product_id: i.productId || null, product_name: i.name, quantity: n(i.qty), unit_price: n(i.price), unit_cost: n(i.cost) })),
  costs: { delivery: n(v.delivery), return_shipping: n(v.returnShip), rto: n(v.rto), cod_fee: n(v.codFee), gateway_fee: n(v.gatewayFee), other: n(v.otherCost) },
});
const toForm = (o: Order): V => ({
  orderRef: o.order_ref, orderDate: o.order_date, customerRef: o.customer_ref ?? '', campaignId: o.campaign_id ?? '', discount: String(o.discount), shipping: String(o.shipping_charged), status: o.status, payment: o.payment_status, refund: String(o.refund_amount),
  delivery: String(o.costs.delivery ?? 0), returnShip: String(o.costs.return_shipping ?? 0), rto: String(o.costs.rto ?? 0), codFee: String(o.costs.cod_fee ?? 0), gatewayFee: String(o.costs.gateway_fee ?? 0), otherCost: String(o.costs.other ?? 0),
  items: o.items.map((i) => ({ productId: i.product_id ?? '', name: i.product_name, qty: String(i.quantity), price: String(i.unit_price), cost: String(i.unit_cost) })),
});

interface Props { currency: string; products: ProductWithCosts[]; campaigns: { id: string; name: string }[]; orders: Order[]; error: string | null }
export function OrdersClient({ currency, products, campaigns, orders, error }: Props) {
  const ask = useConfirm();
  const router = useRouter();
  const [editing, setEditing] = useState<Order | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [q, setQ] = useState(''); const [status, setStatus] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState('');

  const rows = useMemo(() => orders.filter((o) => (!status || o.status === status) && (!from || o.order_date >= from) && (!to || o.order_date <= to) &&
    `${o.order_ref} ${o.customer_ref ?? ''}`.toLowerCase().includes(q.toLowerCase())), [orders, q, status, from, to]);
  const f = funnel(rows);
  const cname = (id: string | null) => campaigns.find((c) => c.id === id)?.name ?? '—';
  const exportCsv = () => downloadCsv('andaza-orders.csv',
    ['order_id', 'order_date', 'customer_ref', 'campaign', 'status', 'payment_status', 'counts_as_sale', 'items', 'items_total', 'discount', 'shipping_charged', 'refund_amount', 'delivery_cost', 'return_shipping_cost', 'rto_cost', 'cod_fee', 'gateway_fee', 'other_cost', 'product_cost'],
    rows.map((o) => [o.order_ref, o.order_date, o.customer_ref, o.campaign_id ? cname(o.campaign_id) : '', o.status, o.payment_status, isSale(o) ? 'yes' : 'no',
      o.items.map((i) => `${i.quantity}x ${i.product_name}`).join('; '), itemsTotal(o), o.discount, o.shipping_charged, o.refund_amount,
      o.costs.delivery ?? 0, o.costs.return_shipping ?? 0, o.costs.rto ?? 0, o.costs.cod_fee ?? 0, o.costs.gateway_fee ?? 0, o.costs.other ?? 0,
      o.items.reduce((s, i) => s + i.quantity * i.unit_cost, 0)]));

  const remove = async (o: Order) => {
    if (!(await ask(`Delete order ${o.order_ref}? This cannot be undone.`))) return;
    const { error } = await createClient().from('orders').delete().eq('id', o.id);
    if (error) return setMsg(error.message);
    setMsg(null); router.refresh();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-serif text-2xl text-brown">Orders &amp; Returns</h1>
        <div className="flex gap-2"><Button variant="outline" onClick={exportCsv} disabled={rows.length === 0}><Download size={16} />Export CSV</Button><Button variant="outline" onClick={() => { setImporting(!importing); setEditing(null); }}><Upload size={16} />Import CSV</Button><Button onClick={() => { setEditing('new'); setImporting(false); }}><Plus size={16} />Add order</Button></div>
      </div>
      {(error || msg) && <Notice kind="error">{error ?? msg}</Notice>}
      {importing && <ImportPanel products={products} campaigns={campaigns} onDone={() => router.refresh()} />}
      {editing && <OrderForm key={editing === 'new' ? 'new' : editing.id} order={editing === 'new' ? null : editing} products={products} campaigns={campaigns} currency={currency} onDone={() => { setEditing(null); router.refresh(); }} onCancel={() => setEditing(null)} />}

      <div className="grid gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <Metric label="Placed" value={String(f.placed)} /><Metric label="Confirmed" value={String(f.confirmed)} /><Metric label="Shipped" value={String(f.shipped)} /><Metric label="Delivered" value={String(f.delivered)} />
        <Metric label="Collected (sales)" value={String(f.collected)} tone="good" /><Metric label="Cancelled" value={String(f.cancelled)} /><Metric label="Returned" value={String(f.returned)} /><Metric label="RTO" value={String(f.rto)} />
      </div>
      <p className="text-xs text-charcoal/60">Counts follow the filters below. Only <strong>delivered + payment collected</strong> orders count as successful sales. Pending, cancelled, returned, RTO and unpaid orders never count as revenue.</p>

      <div className="flex flex-wrap items-end gap-2">
        <Input className="max-w-xs" aria-label="Search orders" placeholder="Search order ID or customer" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Status filter" className="h-10 rounded-md border border-champagne bg-cream px-2 text-sm" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{ORDER_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
        <Input type="date" aria-label="From date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} /><Input type="date" aria-label="To date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <Card className="overflow-x-auto p-0">
        {orders.length === 0 && !editing && !importing && (<EmptyState icon={<Receipt size={22} />} title="No orders yet" action={<><Button onClick={() => { setEditing('new'); setImporting(false); }}><Plus size={16} />Add order</Button><Button variant="outline" onClick={() => { setImporting(true); setEditing(null); }}><Upload size={16} />Import CSV</Button></>}>Orders show what you really collected, including returns and refunds. Add one by hand, import a CSV, or connect your WooCommerce store under Integrations.</EmptyState>)}
        <table hidden={orders.length === 0 && !editing && !importing} className="w-full min-w-[1000px] text-sm">
          <thead className="border-b border-champagne text-left text-xs uppercase text-brown"><tr>{['Order', 'Date', 'Customer', 'Campaign', 'Items', 'Order revenue', 'Status', 'Payment', 'Refund', 'Costs entered', ''].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={11} className="p-6 text-center text-charcoal/60">{orders.length === 0 ? 'No orders yet. Add one or import a CSV.' : 'No orders match the filters.'}</td></tr>}
            {rows.slice(0, 300).map((o) => (
              <tr key={o.id} className="border-b border-champagne/60 last:border-0">
                <td className="p-2 font-medium">{o.order_ref}</td><td className="p-2">{o.order_date}</td><td className="p-2">{o.customer_ref ?? '—'}</td><td className="p-2">{cname(o.campaign_id)}</td>
                <td className="p-2">{o.items.map((i) => `${i.quantity}× ${i.product_name}`).join(', ')}</td>
                <td className="p-2">{fmt(itemsTotal(o) - o.discount, currency)}</td>
                <td className="p-2 capitalize">{o.status}{isSale(o) && <span className="ml-1 text-green-800" title="Counts as a successful sale">✓</span>}</td>
                <td className="p-2">{o.payment_status.replace('_', ' ')}</td><td className="p-2">{o.refund_amount > 0 ? fmt(o.refund_amount, currency) : '—'}</td><td className="p-2">{costTotal(o) > 0 ? fmt(costTotal(o), currency) : '—'}</td>
                <td className="p-2 whitespace-nowrap"><Button variant="ghost" aria-label={`Edit ${o.order_ref}`} onClick={() => { setEditing(o); setImporting(false); }}><Pencil size={16} /></Button><Button variant="ghost" aria-label={`Delete ${o.order_ref}`} onClick={() => remove(o)}><Trash2 size={16} /></Button></td>
              </tr>))}
          </tbody>
        </table>
      </Card>
      {rows.length > 300 && <p className="text-xs text-charcoal/60">Showing the first 300 of {rows.length}. Narrow the filters.</p>}
    </div>
  );
}

function OrderForm({ order, products, campaigns, currency, onDone, onCancel }: { order: Order | null; products: ProductWithCosts[]; campaigns: { id: string; name: string }[]; currency: string; onDone: () => void; onCancel: () => void }) {
  const { project } = useProject();
  const [error, setError] = useState<string | null>(null);
  const { register, control, handleSubmit, watch, setValue, formState: { errors, isSubmitting } } = useForm<V>({
    resolver: zodResolver(orderS),
    defaultValues: order ? toForm(order) : { orderRef: '', orderDate: localISO(new Date(), project.timezone), customerRef: '', campaignId: '', discount: '0', shipping: '0', status: 'pending', payment: 'unpaid', refund: '0', delivery: '0', returnShip: '0', rto: '0', codFee: '0', gatewayFee: '0', otherCost: '0', items: [{ productId: '', name: '', qty: '1', price: '0', cost: '0' }] },
  });
  const { fields, append, remove } = useFieldArray({ control, name: 'items' });
  const w = watch();
  const warnings = (() => { try { return orderWarnings(toOrder(w)); } catch { return []; } })();

  const pickProduct = (i: number, id: string) => {
    const p = products.find((x) => x.id === id);
    if (!p) return;
    setValue(`items.${i}.name`, p.name); setValue(`items.${i}.price`, String(p.selling_price)); setValue(`items.${i}.cost`, String(productUnitCost(p.costs, p.selling_price)));
  };
  const onSubmit = async (v: V) => {
    setError(null);
    const o = toOrder(v);
    const { error } = await createClient().rpc('save_order', {
      p_project_id: project.id, p_id: order?.id ?? null,
      p_order: { order_ref: o.order_ref, order_date: o.order_date, customer_ref: o.customer_ref ?? '', campaign_id: o.campaign_id ?? '', discount: o.discount, shipping_charged: o.shipping_charged, status: o.status, payment_status: o.payment_status, refund_amount: o.refund_amount },
      p_items: o.items.map((i) => ({ product_id: i.product_id ?? '', product_name: i.product_name, quantity: i.quantity, unit_price: i.unit_price, unit_cost: i.unit_cost })),
      p_costs: COST_TYPES.map((t) => ({ type: t, amount: o.costs[t] ?? 0 })),
    });
    if (error) return setError(error.code === '23505' ? 'That order ID already exists.' : error.message);
    onDone();
  };
  return (
    <Card>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <h2 className="font-medium">{order ? `Edit ${order.order_ref}` : 'Add order'}</h2>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Order ID" error={errors.orderRef?.message}><Input {...register('orderRef')} /></Field>
          <Field label="Order date" error={errors.orderDate?.message}><Input type="date" {...register('orderDate')} /></Field>
          <Field label="Customer reference"><Input {...register('customerRef')} /></Field>
          <Field label="Campaign (for profit by campaign)"><select className={sel} {...register('campaignId')}><option value="">None</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Order status"><select className={sel} {...register('status')}>{ORDER_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></Field>
          <Field label="Payment status"><select className={sel} {...register('payment')}>{PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></Field>
          <Field label={`Discount (${currency}, whole order)`} error={errors.discount?.message}><Input inputMode="decimal" {...register('discount')} /></Field>
          <Field label="Shipping charged to customer" error={errors.shipping?.message}><Input inputMode="decimal" {...register('shipping')} /></Field>
          <Field label="Refund amount" error={errors.refund?.message}><Input inputMode="decimal" {...register('refund')} /></Field>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">Items</h3>
          {errors.items?.message && <p role="alert" className="text-xs text-red-700">{errors.items.message}</p>}
          <div className="space-y-2">
            {fields.map((fl, i) => (
              <div key={fl.id} className="grid items-start gap-2 rounded-md border border-champagne p-2 md:grid-cols-[1.2fr_1.2fr_5rem_7rem_7rem_auto]">
                <select aria-label="Product" className={sel} {...register(`items.${i}.productId`, { onChange: (e) => pickProduct(i, e.target.value) })}><option value="">Other / not in list</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                <Field label="Name" error={errors.items?.[i]?.name?.message}><Input {...register(`items.${i}.name`)} /></Field>
                <Field label="Qty" error={errors.items?.[i]?.qty?.message}><Input inputMode="numeric" {...register(`items.${i}.qty`)} /></Field>
                <Field label="Unit price" error={errors.items?.[i]?.price?.message}><Input inputMode="decimal" {...register(`items.${i}.price`)} /></Field>
                <Field label="Unit cost" error={errors.items?.[i]?.cost?.message}><Input inputMode="decimal" {...register(`items.${i}.cost`)} /></Field>
                <Button type="button" variant="ghost" aria-label="Remove item" disabled={fields.length === 1} onClick={() => remove(i)}><Trash2 size={16} /></Button>
              </div>))}
          </div>
          <Button type="button" variant="outline" className="mt-2" onClick={() => append({ productId: '', name: '', qty: '1', price: '0', cost: '0' })}><Plus size={16} />Add item</Button>
          <p className="mt-1 text-xs text-charcoal/60">Unit cost = sourcing + packaging + insert at the time of sale (filled from the product, editable). Delivery, fees and RTO are entered once below, so nothing is counted twice.</p>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">Actual costs incurred on this order</h3>
          <div className="grid gap-3 sm:grid-cols-3 md:grid-cols-6">{COST_FIELDS.map(([k, l]) => <Field key={k} label={l} error={errors[k]?.message}><Input inputMode="decimal" {...register(k)} /></Field>)}</div>
        </div>
        {warnings.length > 0 && <Notice kind="error">Check: {warnings.join(' ')}</Notice>}
        <div className="flex gap-2"><Button type="submit" loading={isSubmitting}>{isSubmitting ? 'Saving…' : 'Save order'}</Button><Button type="button" variant="outline" onClick={onCancel}>Cancel</Button></div>
      </form>
    </Card>
  );
}

function ImportPanel({ products, campaigns, onDone }: { products: ProductWithCosts[]; campaigns: { id: string; name: string }[]; onDone: () => void }) {
  const { project } = useProject();
  const [parsed, setParsed] = useState<ReturnType<typeof parseOrders> | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const [result, setResult] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const onFile = async (file: File | undefined) => {
    setParsed(null); setResult(null); setFileErr(null);
    if (!file) return;
    if (file.size > 5_000_000) return setFileErr('File is over 5 MB. Split it into smaller files.');
    const { records, headers } = toRecords(parseCsv(await file.text()));
    const missing = ['order_id', 'order_date', 'quantity'].filter((h) => !headers.includes(h));
    if (missing.length) return setFileErr(`Missing required column(s): ${missing.join(', ')}. Download the template to see the format.`);
    if (!headers.includes('product_sku') && !headers.includes('product_name')) return setFileErr('Include a product_sku or product_name column.');
    if (records.length > 5000) return setFileErr('More than 5,000 rows. Split the file.');
    setParsed(parseOrders(records, { products: products.map((p) => ({ id: p.id, name: p.name, sku: p.sku, selling_price: p.selling_price, costs: p.costs })), campaigns }));
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = 'andaza-orders-template.csv'; a.click(); URL.revokeObjectURL(url);
  };
  const run = async () => {
    if (!parsed || parsed.orders.length === 0) return;
    setBusy(true); setResult(null);
    const { data, error } = await createClient().rpc('import_orders', { p_project_id: project.id, p_orders: parsed.orders.map((o: ParsedOrder) => ({ order: o.order, items: o.items, costs: o.costs })) });
    setBusy(false);
    if (error) return setResult({ kind: 'error', text: `Nothing was imported (all-or-nothing): ${error.message}` });
    const skipped = (data?.skipped ?? []) as string[];
    setResult({ kind: 'ok', text: `Imported ${data?.inserted ?? 0} orders.${skipped.length ? ` Skipped ${skipped.length} that already exist: ${skipped.slice(0, 10).join(', ')}${skipped.length > 10 ? '…' : ''}.` : ''}` });
    setParsed(null); onDone();
  };
  return (
    <Card className="space-y-3">
      <h2 className="font-medium">Import orders from CSV</h2>
      <p className="text-xs text-charcoal/70">One row per item; repeat order_id for orders with several items (order-level columns are read from the first row). Dates must be YYYY-MM-DD. Statuses: {ORDER_STATUSES.join(', ')}. Existing order IDs are skipped, never overwritten. Orders with any error are left out entirely and listed below.</p>
      <div className="flex flex-wrap items-center gap-2"><input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={(e) => onFile(e.target.files?.[0])} /><Button variant="outline" onClick={download}><Download size={16} />Template</Button></div>
      {fileErr && <Notice kind="error">{fileErr}</Notice>}
      {parsed && (
        <div className="space-y-2 text-sm">
          <p><strong>{parsed.orders.length}</strong> of {parsed.totalOrders} orders are valid{parsed.errors.length > 0 && <>, <strong className="text-red-800">{parsed.errors.length} problem(s)</strong></>}{parsed.warnings.length > 0 && <>, <strong className="text-amber-800">{parsed.warnings.length} warning(s)</strong></>}.</p>
          {parsed.errors.length > 0 && <ul className="max-h-48 list-disc overflow-y-auto pl-5 text-xs text-red-800">{parsed.errors.slice(0, 50).map((e, i) => <li key={i}>Line {e.line}{e.ref && ` (${e.ref})`}: {e.message}</li>)}{parsed.errors.length > 50 && <li>…and {parsed.errors.length - 50} more</li>}</ul>}
          {parsed.warnings.length > 0 && <ul className="max-h-32 list-disc overflow-y-auto pl-5 text-xs text-amber-800">{parsed.warnings.slice(0, 20).map((e, i) => <li key={i}>Line {e.line} ({e.ref}): {e.message}</li>)}</ul>}
          <Button onClick={run} loading={busy} disabled={parsed.orders.length === 0}>{busy ? 'Importing…' : `Import ${parsed.orders.length} valid orders`}</Button>
        </div>
      )}
      <Result msg={result} />
    </Card>
  );
}
