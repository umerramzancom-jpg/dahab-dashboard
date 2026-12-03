'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Download, Pencil, Plus, Trash2 } from 'lucide-react';
import type { z } from 'zod';
import { createClient } from '@/lib/supabase/client';
import { productSchema } from '@/lib/schemas';
import { COST_DEFS, PRODUCT_KEYS, rowsToState, stateToLines, type CostState } from '@/lib/costs';
import { downloadCsv } from '@/lib/download';
import { lineAmount, unitEconomics } from '@/lib/calc';
import { fmt, fmtX } from '@/lib/money';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { CostEditor } from '@/components/cost-editor';
import { useProject } from '@/components/project-context';
import { Package } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { useConfirm } from '@/components/confirm';

type V = z.infer<typeof productSchema>;
interface Props { userId: string; currency: string; products: ProductWithCosts[]; error: string | null }

export function ProductsClient({ userId, currency, products, error }: Props) {
  const ask = useConfirm();
  const [editing, setEditing] = useState<ProductWithCosts | 'new' | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('all');
  const [msg, setMsg] = useState<string | null>(null);
  const router = useRouter();

  const rows = useMemo(() => products
    .filter((p) => (status === 'all' || p.status === status) &&
      `${p.name} ${p.sku ?? ''} ${p.category ?? ''}`.toLowerCase().includes(q.toLowerCase())), [products, q, status]);

  const remove = async (p: ProductWithCosts) => {
    if (!(await ask(`Delete "${p.name}" and its saved costs? Campaigns and orders that reference it will keep their data but lose the link.`))) return;
    const { error } = await createClient().from('products').delete().eq('id', p.id);
    if (error) return setMsg(error.message);
    setMsg(null); router.refresh();
  };

  const exportCsv = () => downloadCsv('andaza-products.csv',
    ['name', 'sku', 'category', 'status', 'selling_price', ...COST_DEFS.map((d) => `${d.key}_amount`), 'total_pre_marketing_costs', 'contribution_before_ads', 'contribution_margin_pct', 'breakeven_roas'],
    rows.map((p) => {
      const lines = p.costs.map((c) => ({ key: c.cost_key, basis: c.basis, value: c.value }));
      const ue = unitEconomics(p.selling_price, lines); const has = lines.length > 0;
      return [p.name, p.sku, p.category, p.status, p.selling_price,
        ...COST_DEFS.map((d) => { const l = lines.find((x) => x.key === d.key); return l ? lineAmount(l, p.selling_price, ue.netRevenue) : null; }),
        has ? ue.totalCosts : null, has ? ue.contribution : null, has ? ue.marginPct : null, has && ue.viable ? ue.breakevenRoas : null];
    }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-serif text-2xl text-brown">Products</h1>
        <div className="flex gap-2"><Button variant="outline" onClick={exportCsv} disabled={rows.length === 0}><Download size={16} />Export CSV</Button><Button onClick={() => setEditing('new')}><Plus size={16} />Add product</Button></div>
      </div>
      {(error || msg) && <Notice kind="error">{error ?? msg}</Notice>}
      {editing && (
        <ProductForm key={editing === 'new' ? 'new' : editing.id} userId={userId} currency={currency}
          product={editing === 'new' ? null : editing}
          onDone={() => { setEditing(null); router.refresh(); }} onCancel={() => setEditing(null)} />
      )}
      <div className="flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder="Search name, SKU, category" aria-label="Search products" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Status filter" className="h-10 rounded-md border border-champagne bg-cream px-2 text-sm" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          <option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
        </select>
      </div>
      <Card className="overflow-x-auto p-0">
        {products.length === 0 && !editing && (<EmptyState icon={<Package size={22} />} title="Add your first product" action={<Button onClick={() => setEditing('new')}><Plus size={16} />Add product</Button>}>Products hold your selling price and costs. Andaza uses them to work out profit per order, break-even ROAS and daily ad budgets. If your store is connected, products can also arrive through Integrations.</EmptyState>)}
        <table hidden={products.length === 0 && !editing} className="w-full min-w-[720px] text-sm">
          <thead className="border-b border-champagne text-left text-xs uppercase text-brown">
            <tr><th className="p-3">Product</th><th className="p-3">Price</th><th className="p-3">Pre-marketing costs</th><th className="p-3">Contribution</th><th className="p-3">Breakeven ROAS</th><th className="p-3">Status</th><th className="p-3" /></tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-charcoal/60">{products.length === 0 ? 'No products yet. Add your first product.' : 'No products match the filter.'}</td></tr>}
            {rows.map((p) => {
              const hasCosts = p.costs.length > 0;
              const ue = unitEconomics(p.selling_price, p.costs.map((c) => ({ key: c.cost_key, basis: c.basis, value: c.value })));
              return (
                <tr key={p.id} className="border-b border-champagne/60 last:border-0">
                  <td className="p-3"><div className="font-medium">{p.name}</div><div className="text-xs text-charcoal/60">{[p.sku, p.category].filter(Boolean).join(' · ')}</div></td>
                  <td className="p-3">{fmt(p.selling_price, currency)}</td>
                  <td className="p-3">{hasCosts ? fmt(ue.totalCosts, currency) : <span className="text-amber-800">No costs entered</span>}</td>
                  <td className={`p-3 ${hasCosts && !ue.viable ? 'text-red-800' : ''}`}>{hasCosts ? fmt(ue.contribution, currency) : '—'}</td>
                  <td className="p-3">{!hasCosts ? '—' : ue.viable ? fmtX(ue.breakevenRoas) : <span className="text-red-800">Not viable</span>}</td>
                  <td className="p-3 capitalize">{p.status}</td>
                  <td className="p-3 text-right whitespace-nowrap">
                    <Button variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}><Pencil size={16} /></Button>
                    <Button variant="ghost" aria-label={`Delete ${p.name}`} onClick={() => remove(p)}><Trash2 size={16} /></Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
      <p className="text-xs text-charcoal/60">Each product has its own price and costs. Edit the full cost list (delivery, RTO, fees, rent...) on the Unit Economics page.</p>
    </div>
  );
}

function ProductForm({ userId, currency, product, onDone, onCancel }: {
  userId: string; currency: string; product: ProductWithCosts | null; onDone: () => void; onCancel: () => void;
}) {
  const { project } = useProject();
  const [costs, setCosts] = useState<CostState>(product ? rowsToState(product.costs, PRODUCT_KEYS) : {});
  const [costErrors, setCostErrors] = useState<ReturnType<typeof stateToLines>['errors']>({});
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<V>({
    resolver: zodResolver(productSchema),
    defaultValues: {
      name: product?.name ?? '', sku: product?.sku ?? '', category: product?.category ?? '',
      sellingPrice: product ? String(product.selling_price) : '', imageUrl: product?.image_url ?? '', status: product?.status ?? 'active',
    },
  });

  const onSubmit = async (v: V) => {
    setError(null);
    const { lines, errors: ce } = stateToLines(costs, PRODUCT_KEYS);
    setCostErrors(ce);
    if (Object.keys(ce).length) return;
    const supabase = createClient();
    const fields = { name: v.name, sku: v.sku || null, category: v.category || null, selling_price: Number(v.sellingPrice), image_url: v.imageUrl || null, status: v.status };
    let id = product?.id;
    if (id) {
      const { error } = await supabase.from('products').update(fields).eq('id', id);
      if (error) return setError(error.code === '23505' ? 'That SKU is already used by another product.' : error.message);
    } else {
      const { data, error } = await supabase.from('products').insert({ ...fields, user_id: userId, project_id: project.id }).select('id').single();
      if (error) return setError(error.code === '23505' ? 'That SKU is already used by another product.' : error.message);
      id = data.id;
    }
    const { error: re } = await supabase.rpc('replace_product_costs', {
      p_product_id: id, p_keys: PRODUCT_KEYS, p_costs: lines.map((l) => ({ key: l.key, basis: l.basis, value: l.value })),
    });
    if (re) return setError(`Product saved, but costs failed: ${re.message}`);
    onDone();
  };

  return (
    <Card>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <h2 className="font-medium">{product ? `Edit ${product.name}` : 'Add product'}</h2>
        {error && <Notice kind="error">{error}</Notice>}
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Product name" error={errors.name?.message}><Input {...register('name')} /></Field>
          <Field label="SKU" error={errors.sku?.message}><Input {...register('sku')} /></Field>
          <Field label="Category" error={errors.category?.message}><Input {...register('category')} /></Field>
          <Field label={`Selling price (${currency})`} error={errors.sellingPrice?.message}><Input inputMode="decimal" {...register('sellingPrice')} /></Field>
          <Field label="Image URL (optional)" error={errors.imageUrl?.message}><Input {...register('imageUrl')} /></Field>
          <Field label="Status" error={errors.status?.message}>
            <select className="h-10 w-full rounded-md border border-champagne bg-cream px-3 text-sm" {...register('status')}><option value="active">Active</option><option value="inactive">Inactive</option></select>
          </Field>
        </div>
        <div><h3 className="mb-2 text-sm font-medium">Product-specific costs</h3>
          <CostEditor keys={PRODUCT_KEYS} state={costs} onChange={setCosts} errors={costErrors} currency={currency} /></div>
        <div className="flex gap-2"><Button type="submit" loading={isSubmitting}>{isSubmitting ? 'Saving…' : 'Save product'}</Button><Button type="button" variant="outline" onClick={onCancel}>Cancel</Button></div>
      </form>
    </Card>
  );
}
