'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { blended, roasIndicator, unitEconomics, winningRoas, type RoasIndicator } from '@/lib/calc';
import { rowsToLines } from '@/lib/costs';
import { fmt, fmtNum, fmtPct, fmtX, num } from '@/lib/money';
import type { ProductWithCosts } from '@/lib/load';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';

const PRESETS = ['1.25', '1.5', '2', '2.5'];
const INDICATOR: Record<RoasIndicator, { text: string; tone: string; note: string }> = {
  no_data: { text: 'No data', tone: 'bg-champagne/50', note: 'Enter spend and purchase value.' },
  not_viable: { text: 'Product not viable', tone: 'bg-red-100 text-red-900', note: 'Contribution is zero or negative, so no ROAS can break even.' },
  below_breakeven: { text: 'Below breakeven', tone: 'bg-red-100 text-red-900', note: 'Attributed ROAS is under breakeven.' },
  above_breakeven: { text: 'Above breakeven', tone: 'bg-amber-100 text-amber-900', note: 'Covers included costs but is under your target.' },
  target_achieved: { text: 'Target achieved', tone: 'bg-green-100 text-green-900', note: 'Target reached, but too few purchases to trust yet.' },
  strong_performer: { text: 'Strong performer', tone: 'bg-green-200 text-green-900', note: 'Target reached with the minimum purchases. Still a testing signal, not a confirmed winner.' },
};

interface Props { currency: string; products: ProductWithCosts[]; error: string | null }
export function BreakevenClient({ currency, products, error }: Props) {
  const { href } = useProject();
  const [mode, setMode] = useState<'single' | 'blended'>('single');
  const [id, setId] = useState(products[0]?.id ?? '');
  const [mult, setMult] = useState('2');
  const [custom, setCustom] = useState(false);
  const [minP, setMinP] = useState('10');
  const [res, setRes] = useState({ spend: '', purchases: '', value: '' });
  const [units, setUnits] = useState<Record<string, string>>({});
  const [adSpend, setAdSpend] = useState('');

  const multNum = num(mult);
  const multValid = multNum !== null && multNum > 0;
  const withEcon = useMemo(() => products.map((p) => ({ p, hasCosts: p.costs.length > 0, ue: unitEconomics(p.selling_price, rowsToLines(p.costs)) })), [products]);
  const sel = withEcon.find((x) => x.p.id === id);

  // blended scenario from the unit mix the user enters (actual order data is used on the Dashboard and Profitability Reports)
  const mix = withEcon.filter((x) => (num(units[x.p.id] ?? '') ?? 0) > 0);
  const revenue = mix.reduce((s, x) => s + x.p.selling_price * (num(units[x.p.id]!) ?? 0), 0);
  const contribution = mix.reduce((s, x) => s + x.ue.contribution * (num(units[x.p.id]!) ?? 0), 0);
  const orders = mix.reduce((s, x) => s + (num(units[x.p.id]!) ?? 0), 0);
  const spendNum = num(adSpend) ?? 0;
  const bl = blended(revenue, contribution, orders, spendNum);
  const naiveAvg = withEcon.length ? withEcon.reduce((s, x) => s + x.p.selling_price, 0) / withEcon.length : 0;

  const be = mode === 'single' ? (sel && sel.hasCosts && sel.ue.viable ? sel.ue.breakevenRoas : null) : bl.breakevenRoas;
  const win = multValid ? winningRoas(be, multNum!) : null;
  const ind = roasIndicator(
    { spend: num(res.spend) ?? 0, purchases: num(res.purchases) ?? 0, value: num(res.value) ?? 0 }, be, multValid ? multNum! : 2, num(minP) ?? 0);
  const rowsRoas = (num(res.spend) ?? 0) > 0 ? (num(res.value) ?? 0) / num(res.spend)! : null;

  if (products.length === 0) return <Card><p className="text-sm">Add products and costs first on <Link className="underline" href={href('/products')}>Products</Link>.</p></Card>;

  return (
    <div className="space-y-4">
      <h1 className="font-serif text-2xl text-brown">Breakeven ROAS</h1>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex flex-wrap gap-2">
        {(['single', 'blended'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={`rounded-md border px-3 py-2 text-sm ${mode === m ? 'border-brown bg-brown text-cream' : 'border-champagne bg-cream'}`}>
            {m === 'single' ? 'Individual product' : 'Blended (product mix)'}
          </button>
        ))}
      </div>

      {mode === 'single' ? (
        <>
          <select aria-label="Product" className="h-10 rounded-md border border-champagne bg-cream px-3 text-sm" value={id} onChange={(e) => setId(e.target.value)}>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({fmt(p.selling_price, currency)})</option>)}
          </select>
          {sel && !sel.hasCosts && <Notice kind="error">This product has no saved costs, so breakeven cannot be calculated. Enter them on <Link className="underline" href={href('/unit-economics')}>Unit Economics</Link>.</Notice>}
          {sel && sel.hasCosts && !sel.ue.viable && <Notice kind="error">Contribution before advertising is {fmt(sel.ue.contribution, currency)}. This product is not viable for paid acquisition under its current cost structure.</Notice>}
          {sel && sel.hasCosts && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Metric label="Breakeven ROAS" value={sel.ue.viable ? fmtX(sel.ue.breakevenRoas) : 'Not viable'} tone={sel.ue.viable ? undefined : 'bad'} help={sel.ue.viable ? `You need ${fmtNum(sel.ue.breakevenRoas)} of revenue per 1 of ad spend to cover the included costs.` : 'No ROAS can break even.'} />
              <Metric label="Max allowable CPA" value={sel.ue.viable ? fmt(sel.ue.maxCpa, currency) : 'Not viable'} help="Most you can pay for one order before it loses money." />
              <Metric label="Contribution margin" value={fmtPct(sel.ue.marginPct)} help="Share of revenue left after non-advertising costs." />
              <Metric label="Profit available before advertising" value={fmt(sel.ue.contribution, currency)} tone={sel.ue.viable ? undefined : 'bad'} help="Per order, from saved costs. Ads must cost less than this." />
            </div>
          )}
        </>
      ) : (
        <Card className="space-y-3">
          <p className="text-sm">Enter expected units per product. Blended breakeven is total revenue ÷ total contribution of that mix, <strong>not</strong> built from an average price{naiveAvg > 0 ? ` (the simple average of your prices, ${fmt(naiveAvg, currency)}, would be misleading)` : ''}. Actual blended figures from real orders are on the Dashboard and Profitability Reports.</p>
          <div className="space-y-2">
            {withEcon.map((x) => (
              <div key={x.p.id} className="grid grid-cols-[1fr_7rem] items-center gap-2 text-sm">
                <span>{x.p.name} <span className="text-charcoal/60">({fmt(x.p.selling_price, currency)}){!x.hasCosts && ' – no costs saved'}</span></span>
                <Input aria-label={`Units of ${x.p.name}`} inputMode="numeric" placeholder="units" value={units[x.p.id] ?? ''} onChange={(e) => setUnits({ ...units, [x.p.id]: e.target.value })} />
              </div>
            ))}
          </div>
          {mix.some((x) => !x.hasCosts) && <Notice kind="error">Some products in this mix have no saved costs, so their contribution is overstated.</Notice>}
          <Field label={`Planned ad spend (${currency}, optional)`}><Input inputMode="decimal" value={adSpend} onChange={(e) => setAdSpend(e.target.value)} /></Field>
          {orders > 0 ? (
            <>
              {bl.breakevenRoas === null && <Notice kind="error">Total contribution of this mix is zero or negative: not viable for paid acquisition.</Notice>}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Metric label="Blended breakeven ROAS" value={bl.breakevenRoas === null ? 'Not viable' : fmtX(bl.breakevenRoas)} help="Total net revenue ÷ total contribution." />
                <Metric label="AOV" value={fmt(bl.aov, currency)} help="Total net revenue ÷ total orders." />
                <Metric label="Weighted avg contribution" value={fmt(bl.avgContribution, currency)} help="Total contribution ÷ total orders." />
                <Metric label="Blended ROAS" value={fmtX(bl.roas)} help="Revenue ÷ ad spend (needs spend)." />
                <Metric label="Net profit after ads" value={fmt(bl.netProfit, currency)} tone={bl.netProfit < 0 ? 'bad' : undefined} help="Contribution − ad spend." />
                <Metric label="Net profit margin" value={fmtPct(bl.netMarginPct)} help="Net profit ÷ net revenue." />
              </div>
            </>
          ) : <p className="text-sm text-charcoal/60">Enter units for at least one product.</p>}
        </Card>
      )}

      <Card className="space-y-3">
        <h2 className="font-medium">Winning ROAS target</h2>
        <div className="flex flex-wrap items-center gap-2">
          {PRESETS.map((p) => (
            <button key={p} onClick={() => { setMult(p); setCustom(false); }} className={`rounded-md border px-3 py-1.5 text-sm ${!custom && mult === p ? 'border-brown bg-brown text-cream' : 'border-champagne bg-cream'}`}>{p}x</button>
          ))}
          <button onClick={() => setCustom(true)} className={`rounded-md border px-3 py-1.5 text-sm ${custom ? 'border-brown bg-brown text-cream' : 'border-champagne bg-cream'}`}>Custom</button>
          {custom && <Input aria-label="Custom multiplier" className="w-24" inputMode="decimal" value={mult} onChange={(e) => setMult(e.target.value)} />}
        </div>
        {!multValid && <p role="alert" className="text-xs text-red-700">Multiplier must be greater than 0.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Metric label="Breakeven ROAS" value={be === null ? '—' : fmtX(be)} />
          <Metric label={`Winning ROAS (breakeven × ${mult || '?'})`} value={win === null ? '—' : fmtX(win)} help="A testing target, not a guarantee of future profitability. The 2x default is a framework choice, not an industry standard." />
        </div>

        <h3 className="pt-2 text-sm font-medium">Check a result against the target</h3>
        <div className="grid gap-2 sm:grid-cols-4">
          <Field label="Ad spend"><Input inputMode="decimal" value={res.spend} onChange={(e) => setRes({ ...res, spend: e.target.value })} /></Field>
          <Field label="Purchases"><Input inputMode="numeric" value={res.purchases} onChange={(e) => setRes({ ...res, purchases: e.target.value })} /></Field>
          <Field label="Attributed purchase value"><Input inputMode="decimal" value={res.value} onChange={(e) => setRes({ ...res, value: e.target.value })} /></Field>
          <Field label="Min purchases for 'strong'"><Input inputMode="numeric" value={minP} onChange={(e) => setMinP(e.target.value)} /></Field>
        </div>
        <div className={`rounded-md p-3 text-sm ${INDICATOR[ind].tone}`}>
          <strong>{INDICATOR[ind].text}</strong>{rowsRoas !== null && ` · ROAS ${fmtX(rowsRoas)} on ${fmt(num(res.spend), currency)} spend and ${num(res.purchases) ?? 0} purchases`}
          <div className="text-xs">{INDICATOR[ind].note}</div>
        </div>
        <p className="text-xs text-charcoal/60">Results are Meta-attributed, not collected revenue. A short burst of high ROAS on few purchases is not a confirmed winner. The full winner workflow (spend, purchases, duration, real profit) is in the AB Testing results stage.</p>
      </Card>
    </div>
  );
}
