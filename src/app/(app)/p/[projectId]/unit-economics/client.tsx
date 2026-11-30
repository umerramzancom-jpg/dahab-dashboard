'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { ALL_KEYS, COST_DEFS, rowsToState, stateToLines, type CostKey, type CostState } from '@/lib/costs';
import { lineAmount, unitEconomics } from '@/lib/calc';
import { localISO } from '@/lib/dates';
import { fmt, fmtPct, fmtX, num } from '@/lib/money';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';
import { CostEditor } from '@/components/cost-editor';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';

interface Props { userId: string; currency: string; products: ProductWithCosts[]; error: string | null }

export function UnitEconomicsClient({ userId, currency, products, error }: Props) {
  const { href } = useProject();
  const [id, setId] = useState(products[0]?.id ?? '');
  const product = products.find((p) => p.id === id);
  return (
    <div className="space-y-4">
      <h1 className="font-serif text-2xl text-brown">Unit Economics</h1>
      {error && <Notice kind="error">{error}</Notice>}
      {products.length === 0 ? (
        <Card><p className="text-sm">Add a product first on the <Link className="underline" href={href('/products')}>Products</Link> page.</p></Card>
      ) : (
        <>
          <select aria-label="Product" className="h-10 rounded-md border border-champagne bg-cream px-3 text-sm" value={id} onChange={(e) => setId(e.target.value)}>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name}{p.status === 'inactive' ? ' (inactive)' : ''}</option>)}
          </select>
          {product && <Editor key={product.id} product={product} userId={userId} currency={currency} />}
        </>
      )}
    </div>
  );
}

function Editor({ product, userId, currency }: { product: ProductWithCosts; userId: string; currency: string }) {
  const router = useRouter();
  const { project } = useProject();
  const [state, setState] = useState<CostState>(rowsToState(product.costs, ALL_KEYS));
  const [discBasis, setDiscBasis] = useState<'fixed' | 'pct'>('fixed');
  const [disc, setDisc] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const { lines, errors } = stateToLines(state, ALL_KEYS);
  const price = product.selling_price;
  const discNum = disc.trim() === '' ? 0 : num(disc);
  const discAmount = discNum === null || discNum < 0 ? null : discBasis === 'pct' ? price * discNum / 100 : discNum;
  const discError = discAmount === null ? 'Enter a valid discount' : discAmount > price ? 'Discount cannot exceed the selling price' : null;
  const valid = Object.keys(errors).length === 0 && !discError;
  const ue = valid ? unitEconomics(price, lines, discAmount ?? 0) : null;
  const amounts: Partial<Record<CostKey, number>> = {};
  if (ue) for (const l of lines) amounts[l.key as CostKey] = lineAmount(l, price, ue.netRevenue);

  const saveCosts = async () => {
    if (!valid) return;
    setBusy(true); setMsg(null);
    const { error } = await createClient().rpc('replace_product_costs', {
      p_product_id: product.id, p_keys: ALL_KEYS, p_costs: lines.map((l) => ({ key: l.key, basis: l.basis, value: l.value })),
    });
    setBusy(false);
    if (error) return setMsg({ kind: 'error', text: error.message });
    setMsg({ kind: 'ok', text: 'Costs saved to this product.' }); router.refresh();
  };
  const saveSnapshot = async () => {
    if (!ue) return;
    setBusy(true); setMsg(null);
    const { error } = await createClient().from('saved_reports').insert({
      user_id: userId, project_id: project.id, title: `${product.name} unit economics ${localISO(new Date(), project.timezone)}`, kind: 'unit_economics',
      snapshot: { product: { id: product.id, name: product.name, sellingPrice: price }, currency, discount: discAmount, costLines: lines, result: ue, savedAt: new Date().toISOString() },
    });
    setBusy(false);
    setMsg(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Snapshot saved. Find it under Saved snapshots on Profitability Reports.' });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-3">
        <Card className="space-y-2">
          <h2 className="text-sm font-medium">Discount on this order (what-if)</h2>
          <div className="grid grid-cols-2 gap-2">
            <select aria-label="Discount type" className="h-10 rounded-md border border-champagne bg-cream px-2 text-sm" value={discBasis} onChange={(e) => setDiscBasis(e.target.value as 'fixed' | 'pct')}>
              <option value="fixed">Fixed amount</option><option value="pct">% of selling price</option>
            </select>
            <Input aria-label="Discount value" inputMode="decimal" placeholder="0" value={disc} onChange={(e) => setDisc(e.target.value)} />
          </div>
          {discError && <p role="alert" className="text-xs text-red-700">{discError}</p>}
          <p className="text-xs text-charcoal/60">Not saved on the product. It only changes net revenue for this calculation and snapshot.</p>
        </Card>
        <CostEditor keys={ALL_KEYS} state={state} onChange={setState} errors={errors} amounts={amounts} currency={currency} />
      </div>
      <div className="space-y-3 lg:sticky lg:top-4 lg:self-start">
        {!ue ? <Notice kind="error">Fix the highlighted inputs to see results.</Notice> : (
          <>
            {lines.length === 0 && <Notice kind="error">No costs entered yet, so contribution equals the full price. Enter your costs for a meaningful result.</Notice>}
            {!ue.viable && lines.length > 0 && <Notice kind="error">Contribution before advertising is zero or negative. This product is not viable for paid acquisition under the current cost structure.</Notice>}
            <Card>
              <table className="w-full text-sm">
                <tbody>
                  <Row l="Selling price" v={fmt(price, currency)} />
                  <Row l="Discount" v={`− ${fmt(discAmount ?? 0, currency)}`} />
                  <Row l="Net revenue" v={fmt(ue.netRevenue, currency)} bold />
                  {COST_DEFS.filter((d) => amounts[d.key] !== undefined).map((d) => <Row key={d.key} l={`− ${d.label}`} v={fmt(amounts[d.key], currency)} muted />)}
                  <Row l="Total pre-marketing costs" v={fmt(ue.totalCosts, currency)} bold />
                  <Row l="Contribution before advertising" v={fmt(ue.contribution, currency)} bold />
                </tbody>
              </table>
            </Card>
            <div className="grid gap-3 sm:grid-cols-2">
              <Metric label="Contribution margin" value={fmtPct(ue.marginPct)} tone={ue.viable ? undefined : 'bad'} help="Contribution before advertising divided by net revenue." />
              <Metric label="Max allowable CPA" value={ue.viable ? fmt(ue.maxCpa, currency) : 'Not viable'} tone={ue.viable ? undefined : 'bad'} help="Ad cost per order at which this order exactly breaks even, given the costs included above." />
              <Metric label="Breakeven ROAS" value={ue.viable ? fmtX(ue.breakevenRoas) : 'Not viable'} tone={ue.viable ? undefined : 'bad'} help="Net revenue divided by contribution before advertising." />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={saveCosts} disabled={busy}>Save costs to product</Button>
              <Button variant="outline" onClick={saveSnapshot} disabled={busy}>Save snapshot to history</Button>
            </div>
          </>
        )}
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        <p className="text-xs text-charcoal/60">Formulas: Contribution = Net revenue − variable non-advertising costs. Margin = Contribution ÷ Net revenue. Max CPA = Contribution. Percent costs use list price or post-discount revenue as selected. Each expense can be entered only once.</p>
      </div>
    </div>
  );
}
const Row = ({ l, v, bold, muted }: { l: string; v: string; bold?: boolean; muted?: boolean }) => (
  <tr className="border-b border-champagne/60 last:border-0"><td className={`py-1.5 ${bold ? 'font-medium' : ''} ${muted ? 'pl-3 text-charcoal/70' : ''}`}>{l}</td><td className={`py-1.5 text-right ${bold ? 'font-medium' : ''}`}>{v}</td></tr>
);
