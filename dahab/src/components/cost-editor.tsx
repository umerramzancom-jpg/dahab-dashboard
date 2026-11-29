'use client';
import { COST_DEFS, BASIS_LABEL, type CostKey, type CostState } from '@/lib/costs';
import type { CostBasis } from '@/lib/calc';
import { fmt } from '@/lib/money';
import { Input } from '@/components/ui/input';

interface Props {
  keys: readonly CostKey[]; state: CostState; onChange: (s: CostState) => void;
  errors?: Partial<Record<CostKey, string>>; amounts?: Partial<Record<CostKey, number>>; currency: string;
}
export function CostEditor({ keys, state, onChange, errors = {}, amounts, currency }: Props) {
  const set = (k: CostKey, patch: Partial<{ basis: CostBasis; value: string }>) =>
    onChange({ ...state, [k]: { basis: state[k]?.basis ?? 'fixed', value: state[k]?.value ?? '', ...patch } });
  return (
    <div className="space-y-3">
      {COST_DEFS.filter((d) => keys.includes(d.key)).map((d) => (
        <div key={d.key} className="rounded-md border border-champagne p-3">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-sm font-medium">{d.label}</span>
            {amounts?.[d.key] !== undefined && <span className="text-xs text-brown">= {fmt(amounts[d.key], currency)}</span>}
          </div>
          <p className="mb-2 text-xs text-charcoal/60">{d.hint}</p>
          <div className="grid grid-cols-2 gap-2">
            <select aria-label={`${d.label} basis`} className="h-10 rounded-md border border-champagne bg-cream px-2 text-sm"
              value={state[d.key]?.basis ?? 'fixed'} onChange={(e) => set(d.key, { basis: e.target.value as CostBasis })}>
              {(Object.keys(BASIS_LABEL) as CostBasis[]).map((b) => <option key={b} value={b}>{BASIS_LABEL[b]}</option>)}
            </select>
            <Input aria-label={`${d.label} value`} inputMode="decimal" placeholder="blank = not included"
              value={state[d.key]?.value ?? ''} onChange={(e) => set(d.key, { value: e.target.value })} />
          </div>
          {errors[d.key] && <p role="alert" className="mt-1 text-xs text-red-700">{errors[d.key]}</p>}
        </div>
      ))}
    </div>
  );
}
