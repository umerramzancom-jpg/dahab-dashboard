'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { budgetPlan, budgetVsCpa, heuristicAdSetBudget, unitEconomics } from '@/lib/calc';
import { rowsToLines } from '@/lib/costs';
import { fmt, fmtNum, num } from '@/lib/money';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';
import { Result } from '@/components/toast';
import { usePending } from '@/lib/use-pending';

interface Plan { id: string; name: string; product_id: string | null; ad_sets: number; ads_per_ad_set: number; daily_budget_per_ad_set: number; testing_days: number; used_heuristic: boolean; created_at: string }
interface Props { userId: string; currency: string; products: ProductWithCosts[]; plans: Plan[]; error: string | null }

const posInt = (s: string) => { const v = num(s); return v !== null && Number.isInteger(v) && v > 0 ? v : null; };

export function BudgetClient({ userId, currency, products, plans, error }: Props) {
  const router = useRouter();
  const { project } = useProject();
  const [pid, setPid] = useState('');
  const [adSets, setAdSets] = useState('5');
  const [ads, setAds] = useState('3');
  const [perSet, setPerSet] = useState('');
  const [days, setDays] = useState('7');
  const [heur, setHeur] = useState(false);
  const [name, setName] = useState('');
  const [customDaily, setCustomDaily] = useState('');
  const [expCpa, setExpCpa] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const product = products.find((p) => p.id === pid);
  const ue = product && product.costs.length > 0 ? unitEconomics(product.selling_price, rowsToLines(product.costs)) : null;
  const maxCpa = ue && ue.viable ? ue.maxCpa : null;

  const nSets = posInt(adSets), nAds = posInt(ads), nDays = posInt(days), per = num(perSet);
  const inputsOk = nSets !== null && nAds !== null && nDays !== null && per !== null && per >= 0;
  const plan = inputsOk ? budgetPlan(per!, nSets!, nDays!) : null;

  const cd = num(customDaily), ec = num(expCpa);
  const custom = cd !== null && cd >= 0 ? budgetVsCpa(cd, maxCpa ?? 0) : null;

  const _save = async () => {
    if (!plan || !inputsOk) return;
    if (!name.trim()) return setMsg({ kind: 'error', text: 'Give the plan a name.' });
    const { error } = await createClient().from('budget_plans').insert({
      user_id: userId, project_id: project.id, product_id: pid || null, name: name.trim(), ad_sets: nSets, ads_per_ad_set: nAds,
      daily_budget_per_ad_set: per, testing_days: nDays, used_heuristic: heur,
    });
    if (error) return setMsg({ kind: 'error', text: error.message });
    setMsg({ kind: 'ok', text: 'Plan saved.' }); setName(''); router.refresh();
  };
  const [save, saveBusy] = usePending(_save);
  const del = async (id: string) => {
    const { error } = await createClient().from('budget_plans').delete().eq('id', id);
    if (error) return setMsg({ kind: 'error', text: error.message });
    router.refresh();
  };

  return (
    <div className="space-y-4">
      <h1 className="font-serif text-2xl text-brown">Budget Calculator</h1>
      {(error) && <Notice kind="error">{error}</Notice>}
      <Card className="space-y-3">
        <h2 className="font-medium">Testing budget</h2>
        <select aria-label="Product" className="h-10 rounded-md border border-champagne bg-cream px-3 text-sm" value={pid} onChange={(e) => { setPid(e.target.value); setHeur(false); }}>
          <option value="">No product selected</option>
          {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({fmt(p.selling_price, currency)})</option>)}
        </select>
        <div className="grid gap-2 sm:grid-cols-4">
          <Field label="Ad sets"><Input inputMode="numeric" value={adSets} onChange={(e) => setAdSets(e.target.value)} /></Field>
          <Field label="Ads per ad set"><Input inputMode="numeric" value={ads} onChange={(e) => setAds(e.target.value)} /></Field>
          <Field label={`Daily budget per ad set (${currency})`}><Input inputMode="decimal" value={perSet} onChange={(e) => { setPerSet(e.target.value); setHeur(false); }} /></Field>
          <Field label="Testing days"><Input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={!product} onClick={() => { if (product) { setPerSet(String(heuristicAdSetBudget(product.selling_price))); setHeur(true); } }}>
            Fill with selling price ÷ 6 (optional heuristic)
          </Button>
          <span className="text-xs text-charcoal/60">A starting idea from one training framework. It is not a Meta rule or an industry standard. Enter any budget you prefer.</span>
        </div>
        {!inputsOk && <p role="alert" className="text-xs text-red-700">Enter whole numbers above 0 for ad sets, ads and days, and a budget of 0 or more.</p>}
        {plan && (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Metric label="Total ads" value={String(nSets! * nAds!)} help="Ad sets × ads per ad set." />
              <Metric label="Daily campaign budget" value={fmt(plan.daily, currency)} help="Budget per ad set × ad sets." />
              <Metric label="Estimated testing spend" value={fmt(plan.total, currency)} help="Daily campaign budget × testing days." />
              <Metric label="Orders needed to break even" value={maxCpa ? fmtNum(plan.total / maxCpa, 1) : '—'} help={maxCpa ? `Testing spend ÷ max allowable CPA (${fmt(maxCpa, currency)}).` : 'Needs a selected product with saved, viable costs.'} />
            </div>
            {product && !ue && <Notice kind="error">This product has no saved costs, so it cannot be compared with allowable CPA.</Notice>}
            {ue && !ue.viable && <Notice kind="error">This product has zero or negative contribution, so no ad spend can break even.</Notice>}
            {maxCpa && (
              <p className="text-sm">At exactly the max CPA, each ad set (<strong>{fmt(per, currency)}/day</strong>) would buy about <strong>{fmtNum(per! / maxCpa, 2)}</strong> orders per day, and the whole campaign about <strong>{fmtNum(plan.daily / maxCpa, 2)}</strong>. Fewer than 1 order/day per ad set means tests may take long to reach a meaningful sample.</p>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Plan name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Button onClick={save} loading={saveBusy}>Save plan</Button>
            </div>
          </>
        )}
        <Result msg={msg} />
      </Card>

      <Card className="space-y-3">
        <h2 className="font-medium">Custom daily budget check</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={`Daily advertising budget (${currency})`}><Input inputMode="decimal" value={customDaily} onChange={(e) => setCustomDaily(e.target.value)} /></Field>
          <Field label={`Your expected CPA (${currency}, optional)`}><Input inputMode="decimal" value={expCpa} onChange={(e) => setExpCpa(e.target.value)} /></Field>
        </div>
        {cd !== null && cd >= 0 && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric label="Orders/day at max CPA" value={maxCpa ? fmtNum(custom?.expectedPurchasesAtMaxCpa, 2) : '—'} help={maxCpa ? `Budget ÷ allowable CPA (${fmt(maxCpa, currency)}); the best case that still breaks even.` : 'Select a product with viable saved costs above.'} />
            <Metric label="Orders/day at your CPA" value={ec && ec > 0 ? fmtNum(cd / ec, 2) : '—'} help="Budget ÷ the CPA you expect." />
            <Metric label="Your CPA vs allowable" value={ec !== null && maxCpa ? (ec <= maxCpa ? 'Within allowable' : 'Above allowable') : '—'} tone={ec !== null && maxCpa ? (ec <= maxCpa ? 'good' : 'bad') : undefined} help="Above allowable means each order loses money before overhead not included in costs." />
          </div>
        )}
      </Card>

      <Card className="p-0">
        <h2 className="p-4 font-medium">Saved plans</h2>
        {plans.length === 0 ? <p className="px-4 pb-4 text-sm text-charcoal/60">No saved plans yet.</p> : (
          <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm">
            <thead className="border-y border-champagne text-left text-xs uppercase text-brown"><tr><th className="p-3">Plan</th><th className="p-3">Structure</th><th className="p-3">Daily</th><th className="p-3">Total</th><th className="p-3" /></tr></thead>
            <tbody>{plans.map((p) => {
              const b = budgetPlan(p.daily_budget_per_ad_set, p.ad_sets, p.testing_days);
              return <tr key={p.id} className="border-b border-champagne/60 last:border-0">
                <td className="p-3">{p.name}{p.used_heuristic && <span className="ml-1 text-xs text-charcoal/60">(price ÷ 6)</span>}</td>
                <td className="p-3">{p.ad_sets} ad sets × {p.ads_per_ad_set} ads, {p.testing_days} days</td>
                <td className="p-3">{fmt(b.daily, currency)}</td><td className="p-3">{fmt(b.total, currency)}</td>
                <td className="p-3 text-right"><Button variant="ghost" aria-label={`Delete ${p.name}`} onClick={() => del(p.id)}><Trash2 size={16} /></Button></td>
              </tr>;
            })}</tbody></table></div>
        )}
      </Card>
    </div>
  );
}
