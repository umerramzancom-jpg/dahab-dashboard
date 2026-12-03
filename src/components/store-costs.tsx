'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { GLOBAL_DEFS, GLOBAL_KEYS, validateGlobal, type Allocation, type GlobalCost, type PctBasis, type Targets } from '@/lib/global-costs';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';
import { Result } from '@/components/toast';

interface Props { userId: string; projectId: string; currency: string; globals: GlobalCost[]; targets: Targets; needsMigration: boolean; detail?: string }
interface Draft { key: string; label: string; enabled: boolean; fixed: string; pct: string; pctBasis: PctBasis; allocation: Allocation }
const toDraft = (g: GlobalCost): Draft => ({ key: g.key, label: g.label, enabled: g.enabled, fixed: g.fixed ? String(g.fixed) : '', pct: g.pct ? String(g.pct) : '', pctBasis: g.pctBasis, allocation: g.allocation });
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

export function StoreCosts({ userId, projectId, currency, globals, targets, needsMigration, detail }: Props) {
  const router = useRouter();
  const [rows, setRows] = useState<Draft[]>(globals.map(toDraft));
  const [t, setT] = useState({ profit: targets.profitPerOrder ? String(targets.profitPerOrder) : '', margin: targets.marginPct ? String(targets.marginPct) : '', low: String(targets.budgetLow), high: String(targets.budgetHigh) });
  const [newLabel, setNewLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const set = (key: string, patch: Partial<Draft>) => setRows((r) => r.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const n = (v: string) => (v.trim() === '' ? 0 : Number(v));

  const addExtra = () => {
    const k = `extra_${slug(newLabel)}`;
    if (!slug(newLabel)) return setMsg({ kind: 'error', text: 'Give the new cost a name.' });
    if (rows.some((r) => r.key === k)) return setMsg({ kind: 'error', text: 'You already have a cost with that name.' });
    setRows((r) => [...r, { key: k, label: newLabel.trim().slice(0, 80), enabled: true, fixed: '', pct: '', pctBasis: 'order_revenue', allocation: 'per_order' }]);
    setNewLabel(''); setMsg(null);
  };

  const save = async () => {
    setMsg(null);
    const parsed: GlobalCost[] = rows.map((r) => ({ key: r.key, label: r.label, enabled: r.enabled, fixed: n(r.fixed), pct: n(r.pct), pctBasis: r.pctBasis, allocation: r.allocation }));
    for (const g of parsed) { const e = validateGlobal(g); if (e) return setMsg({ kind: 'error', text: `${g.label}: ${e}` }); }
    const profit = n(t.profit), margin = t.margin.trim() === '' ? null : Number(t.margin), low = n(t.low), high = n(t.high);
    if (!(profit >= 0) || (margin !== null && !(margin >= 0 && margin < 100))) return setMsg({ kind: 'error', text: 'Desired profit must be 0 or more and the margin below 100%.' });
    if (!(low > 0) || !(high >= low)) return setMsg({ kind: 'error', text: 'The testing-budget multipliers must be positive, and the high one at least the low one.' });
    setBusy(true);
    const supabase = createClient();
    const { error } = await supabase.from('store_cost_settings').upsert(
      parsed.map((g) => ({ user_id: userId, project_id: projectId, cost_key: g.key, label: g.label, enabled: g.enabled, fixed_amount: g.fixed, pct: g.pct, pct_basis: g.pctBasis, allocation: g.allocation })),
      { onConflict: 'project_id,cost_key' });
    const { error: e2 } = error ? { error } : await supabase.from('projects').update({ target_profit_per_order: profit, target_margin_pct: margin, budget_multiplier_low: low, budget_multiplier_high: high }).eq('id', projectId);
    setBusy(false);
    if (error || e2) return setMsg({ kind: 'error', text: (error ?? e2)!.message });
    setMsg({ kind: 'ok', text: 'Saved. New and updated orders use these costs from now on. Orders already imported keep the costs they were recorded with.' });
    router.refresh();
  };

  if (needsMigration) return (
    <Card className="space-y-2">
      <h2 className="font-serif text-lg text-brown">Global Store Cost Settings</h2>
      <Notice kind="error">This feature needs database migration 0010. Run supabase/migrations/0010_global_costs.sql in the Supabase SQL editor, then reload this page.{detail && <> The database said: <code>{detail}</code></>}</Notice>
    </Card>
  );
  return (
    <Card className="space-y-4">
      <div>
        <h2 className="font-serif text-lg text-brown">Global Store Cost Settings</h2>
        <p className="text-sm text-charcoal/70">Set common costs once. They apply to every product in this project, including new ones. A product can use the global value, its own value, or exclude the cost (Unit Economics page). Amounts are in {currency}.</p>
      </div>
      {rows.map((r) => {
        const def = GLOBAL_DEFS.find((d) => d.key === r.key);
        return (
          <div key={r.key} className="rounded-md border border-champagne p-3">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={r.enabled} onChange={(e) => set(r.key, { enabled: e.target.checked })} aria-label={`Enable ${r.label}`} />
              {r.label}
              {!GLOBAL_KEYS.includes(r.key) && <span className="text-xs font-normal text-charcoal/60">(custom store cost)</span>}
            </label>
            {def && <p className="mb-2 mt-1 text-xs text-charcoal/60">{def.hint}</p>}
            <div className={`grid gap-2 sm:grid-cols-2 ${r.enabled ? '' : 'opacity-50'}`}>
              <div><span className="text-xs text-charcoal/70">Fixed amount ({currency})</span>
                <Input aria-label={`${r.label} fixed amount`} inputMode="decimal" placeholder="0" value={r.fixed} disabled={!r.enabled} onChange={(e) => set(r.key, { fixed: e.target.value })} /></div>
              <div><span className="text-xs text-charcoal/70">Fixed amount is charged</span>
                <select aria-label={`${r.label} allocation`} className="h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm" value={r.allocation} disabled={!r.enabled} onChange={(e) => set(r.key, { allocation: e.target.value as Allocation })}>
                  <option value="per_order">Once per order (recommended)</option><option value="per_item">Per item</option>
                </select></div>
              <div><span className="text-xs text-charcoal/70">Percentage (%)</span>
                <Input aria-label={`${r.label} percentage`} inputMode="decimal" placeholder="0" value={r.pct} disabled={!r.enabled} onChange={(e) => set(r.key, { pct: e.target.value })} /></div>
              <div><span className="text-xs text-charcoal/70">Percentage is taken from</span>
                <select aria-label={`${r.label} percentage basis`} className="h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm" value={r.pctBasis} disabled={!r.enabled} onChange={(e) => set(r.key, { pctBasis: e.target.value as PctBasis })}>
                  <option value="order_revenue">Order value (after discount)</option><option value="selling_price">Selling price</option>
                </select></div>
            </div>
          </div>
        );
      })}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[14rem] flex-1"><span className="text-xs text-charcoal/70">Add another store cost (e.g. Insurance)</span>
          <Input aria-label="New store cost name" value={newLabel} maxLength={80} onChange={(e) => setNewLabel(e.target.value)} /></div>
        <Button variant="outline" onClick={addExtra} type="button">Add cost</Button>
      </div>

      <div className="space-y-2 border-t border-champagne pt-3">
        <h3 className="text-sm font-medium">Profit target and testing budget</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <div><span className="text-xs text-charcoal/70">Desired profit per order ({currency})</span><Input aria-label="Desired profit per order" inputMode="decimal" placeholder="0" value={t.profit} onChange={(e) => setT({ ...t, profit: e.target.value })} /></div>
          <div><span className="text-xs text-charcoal/70">or desired margin (% of order value)</span><Input aria-label="Desired margin" inputMode="decimal" placeholder="blank = not used" value={t.margin} onChange={(e) => setT({ ...t, margin: e.target.value })} /></div>
          <div><span className="text-xs text-charcoal/70">Testing budget: low multiple of target CPA</span><Input aria-label="Budget multiplier low" inputMode="decimal" value={t.low} onChange={(e) => setT({ ...t, low: e.target.value })} /></div>
          <div><span className="text-xs text-charcoal/70">Testing budget: high multiple of target CPA</span><Input aria-label="Budget multiplier high" inputMode="decimal" value={t.high} onChange={(e) => setT({ ...t, high: e.target.value })} /></div>
        </div>
        <p className="text-xs text-charcoal/60">If both a profit amount and a margin are set, the larger profit is used. Target CPA = profit before ads − desired profit. Recommended daily testing budget = target CPA × the multiples above.</p>
      </div>
      <Button onClick={save} loading={busy}>{busy ? 'Saving…' : 'Save store costs'}</Button>
      <Result msg={msg} />
    </Card>
  );
}
