'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { ALL_KEYS, COST_DEFS, rowsToState, stateToLines, type CostKey, type CostState } from '@/lib/costs';
import { lineAmount, unitEconomics, type CostBasis, type CostLine } from '@/lib/calc';
import { GLOBAL_KEYS, VIABILITY_LABEL, globalAmountFor, productEconomics, type GlobalCost, type Targets } from '@/lib/global-costs';
import { localISO } from '@/lib/dates';
import { fmt, fmtPct, fmtX, num } from '@/lib/money';
import { BASIS_LABEL } from '@/lib/costs';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';
import { CostEditor } from '@/components/cost-editor';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';
import { Result } from '@/components/toast';

interface Props { userId: string; currency: string; products: ProductWithCosts[]; error: string | null; globals: GlobalCost[]; targets: Targets; needsMigration: boolean }
type Mode = 'inherit' | 'custom' | 'exclude';
interface Ov { mode: Mode; basis: CostBasis; value: string }
const LOCAL_KEYS = ALL_KEYS.filter((k) => !GLOBAL_KEYS.includes(k));

export function UnitEconomicsClient({ userId, currency, products, error, globals, targets, needsMigration }: Props) {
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
          {product && <Editor key={product.id} product={product} userId={userId} currency={currency} globals={globals} targets={targets} needsMigration={needsMigration} />}
        </>
      )}
    </div>
  );
}

function Editor({ product, userId, currency, globals, targets, needsMigration }: { product: ProductWithCosts; userId: string; currency: string; globals: GlobalCost[]; targets: Targets; needsMigration: boolean }) {
  const router = useRouter();
  const { project } = useProject();
  const [state, setState] = useState<CostState>(rowsToState(product.costs, LOCAL_KEYS));
  const [ovs, setOvs] = useState<Record<string, Ov>>(() => Object.fromEntries(globals.map((g) => {
    const row = product.costs.find((c) => c.cost_key === g.key);
    return [g.key, row ? { mode: (row.mode === 'exclude' ? 'exclude' : 'custom') as Mode, basis: row.basis, value: row.mode === 'exclude' ? '' : String(row.value) } : { mode: 'inherit' as Mode, basis: 'fixed' as CostBasis, value: '' }];
  })));
  const [discBasis, setDiscBasis] = useState<'fixed' | 'pct'>('fixed');
  const [disc, setDisc] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const { lines: localLines, errors } = stateToLines(state, LOCAL_KEYS);
  const ovErrors: Record<string, string> = {};
  const globalLines: CostLine[] = [];
  const globalRows: { key: string; basis: CostBasis; value: number; mode: 'custom' | 'exclude' }[] = [];
  const price = product.selling_price;
  for (const g of globals) {
    const o = ovs[g.key]; if (!o) continue;
    if (o.mode === 'exclude') globalRows.push({ key: g.key, basis: 'fixed', value: 0, mode: 'exclude' });
    else if (o.mode === 'custom') {
      const v = Number(o.value);
      if (o.value.trim() === '' || !Number.isFinite(v) || v < 0) ovErrors[g.key] = 'Enter a number of 0 or more';
      else if (o.basis !== 'fixed' && v > 100) ovErrors[g.key] = 'A percentage cannot exceed 100';
      else { globalLines.push({ key: g.key, basis: o.basis, value: v }); globalRows.push({ key: g.key, basis: o.basis, value: v, mode: 'custom' }); }
    }
  }
  const discNum = disc.trim() === '' ? 0 : num(disc);
  const discAmount = discNum === null || discNum < 0 ? null : discBasis === 'pct' ? price * discNum / 100 : discNum;
  const discError = discAmount === null ? 'Enter a valid discount' : discAmount > price ? 'Discount cannot exceed the selling price' : null;
  const valid = Object.keys(errors).length === 0 && Object.keys(ovErrors).length === 0 && !discError;
  // inherited global costs are computed here for display only; they are never copied into the product's rows
  const inherited: CostLine[] = globals.filter((g) => g.enabled && ovs[g.key]?.mode === 'inherit').map((g) => ({ key: g.key, basis: 'fixed' as CostBasis, value: globalAmountFor(g, price, discAmount ?? 0) })).filter((l) => l.value > 0);
  const lines = [...localLines, ...globalLines, ...inherited];
  const ue = valid ? unitEconomics(price, lines, discAmount ?? 0) : null;
  const pe = valid ? productEconomics(price, lines, targets, discAmount ?? 0) : null;
  const amounts: Partial<Record<CostKey, number>> = {};
  const amountsAny: Record<string, number> = {};
  if (ue) for (const l of lines) { amountsAny[l.key] = lineAmount(l, price, ue.netRevenue); amounts[l.key as CostKey] = amountsAny[l.key]; }

  const saveCosts = async () => {
    if (!valid) return;
    setBusy(true); setMsg(null);
    const { error } = await createClient().rpc('replace_product_costs', {
      p_product_id: product.id, p_keys: [...LOCAL_KEYS, ...globals.map((g) => g.key)], p_costs: [...localLines.map((l) => ({ key: l.key, basis: l.basis, value: l.value })), ...globalRows],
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
        <Card className="space-y-3">
          <div>
            <h2 className="text-sm font-medium">Store-wide costs for this product</h2>
            <p className="text-xs text-charcoal/60">Set once under Project settings → Global Store Cost Settings. Here you can keep the global value, give this product its own value, or exclude the cost.</p>
            {needsMigration && <p className="mt-1 text-xs text-red-700">Migration 0010 has not been run yet, so global defaults are off.</p>}
          </div>
          {globals.map((g) => {
            const o = ovs[g.key]!; const amt = amountsAny[g.key];
            return (
              <div key={g.key} className="rounded-md border border-champagne p-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-medium">{g.label}</span>
                  {amt !== undefined && <span className="text-xs text-brown">= {fmt(amt, currency)}</span>}
                </div>
                <select aria-label={`${g.label} for this product`} className="mt-2 h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm" value={o.mode}
                  onChange={(e) => setOvs({ ...ovs, [g.key]: { ...o, mode: e.target.value as Mode } })}>
                  <option value="inherit">{g.enabled ? 'Use global default' : 'Use global default (currently off: not applied)'}</option>
                  <option value="custom">Custom value for this product</option>
                  <option value="exclude">Exclude this cost</option>
                </select>
                {o.mode === 'custom' && (
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <select aria-label={`${g.label} basis`} className="h-10 rounded-md border border-champagne bg-cream px-2 text-sm" value={o.basis} onChange={(e) => setOvs({ ...ovs, [g.key]: { ...o, basis: e.target.value as CostBasis } })}>
                      {(Object.keys(BASIS_LABEL) as CostBasis[]).map((b) => <option key={b} value={b}>{BASIS_LABEL[b]}</option>)}
                    </select>
                    <Input aria-label={`${g.label} value`} inputMode="decimal" value={o.value} onChange={(e) => setOvs({ ...ovs, [g.key]: { ...o, value: e.target.value } })} />
                  </div>
                )}
                {ovErrors[g.key] && <p role="alert" className="mt-1 text-xs text-red-700">{ovErrors[g.key]}</p>}
              </div>
            );
          })}
          <p className="text-xs text-charcoal/60">Per-order costs such as packaging are shown here for a single-item order. A multi-item order is charged once, not per item.</p>
        </Card>
        <CostEditor keys={LOCAL_KEYS} state={state} onChange={setState} errors={errors} amounts={amounts} currency={currency} />
      </div>
      <div className="space-y-3 lg:sticky lg:top-4 lg:self-start">
        {!ue ? <Notice kind="error">Fix the highlighted inputs to see results.</Notice> : (
          <>
            {lines.length === 0 && <Notice kind="error">No costs entered yet, so contribution equals the full price. Enter your costs for a meaningful result.</Notice>}
            {!ue.viable && lines.length > 0 && <Notice kind="error">Contribution before advertising is zero or negative. This product is not viable for paid acquisition under the current cost structure.</Notice>}
            <Card className="overflow-x-auto">
              <table className="w-full min-w-[360px] text-sm">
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
              <Metric label="Profit before advertising" value={fmt(ue.contribution, currency)} tone={ue.viable ? undefined : 'bad'} help="Selling price (after discount) minus every variable cost above." />
              <Metric label="Contribution margin" value={fmtPct(ue.marginPct)} tone={ue.viable ? undefined : 'bad'} help="Profit before advertising divided by net revenue." />
              <Metric label="Break-even ROAS" value={ue.viable ? fmtX(ue.breakevenRoas) : 'Not Profitable'} tone={ue.viable ? undefined : 'bad'} help="Net revenue divided by profit before advertising. Below this you lose money on ads." />
              <Metric label="Break-even CPA" value={pe?.breakevenCpa != null ? fmt(pe.breakevenCpa, currency) : 'Not Profitable'} tone={ue.viable ? undefined : 'bad'} help="The most you can pay per order and still break even. It equals profit before advertising." />
              <Metric label="Target CPA" value={pe?.targetCpa != null ? fmt(pe.targetCpa, currency) : ue.viable ? 'Target unreachable' : 'Not Profitable'} tone={pe?.targetCpa != null ? undefined : 'bad'} help="Break-even CPA minus your desired profit per order (set in Project settings). This is the CPA to aim for." />
              <Metric label="Target ROAS" value={pe?.targetRoas != null ? fmtX(pe.targetRoas) : '—'} help="Net revenue divided by target CPA: the ROAS needed to earn your desired profit." />
            </div>
            {pe && pe.budgetLow != null && pe.budgetHigh != null && (
              <Card><p className="text-sm font-medium">Recommended daily testing budget</p>
                <p className="text-lg text-brown">{fmt(pe.budgetLow, currency)} – {fmt(pe.budgetHigh, currency)} <span className="text-xs text-charcoal/60">per day</span></p>
                <p className="text-xs text-charcoal/60">Target CPA × {targets.budgetLow} to {targets.budgetHigh}: enough spend to expect a couple of orders a day at your target. A starting rule of thumb, not a guarantee.</p></Card>
            )}
            {pe && <p className="text-xs text-charcoal/70">Status: <span className="font-medium">{VIABILITY_LABEL[pe.viability]}</span>{pe.viability === 'target_unreachable' ? '. It breaks even but cannot reach your desired profit per order at this price and cost.' : ''}</p>}
            <div className="flex flex-wrap gap-2">
              <Button onClick={saveCosts} loading={busy}>Save costs to product</Button>
              <Button variant="outline" onClick={saveSnapshot} loading={busy}>Save snapshot to history</Button>
            </div>
          </>
        )}
        <Result msg={msg} />
        <p className="text-xs text-charcoal/60">Formulas: Profit before ads = Net revenue − variable non-advertising costs. Break-even ROAS = Net revenue ÷ Profit before ads. Break-even CPA = Profit before ads. Target CPA = Profit before ads − desired profit per order. Percent costs use list price or post-discount revenue as selected. Each expense can be entered only once.</p>
      </div>
    </div>
  );
}
const Row = ({ l, v, bold, muted }: { l: string; v: string; bold?: boolean; muted?: boolean }) => (
  <tr className="border-b border-champagne/60 last:border-0"><td className={`py-1.5 ${bold ? 'font-medium' : ''} ${muted ? 'pl-3 text-charcoal/70' : ''}`}>{l}</td><td className={`py-1.5 text-right ${bold ? 'font-medium' : ''}`}>{v}</td></tr>
);
