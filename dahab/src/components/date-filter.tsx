'use client';
import { PRESET_LABEL, type Preset } from '@/lib/dates';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export function DateFilter({ preset, from, to, onPreset, onCustom }: { preset: Preset; from: string; to: string; onPreset: (p: Preset) => void; onCustom: (from: string, to: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {(Object.keys(PRESET_LABEL) as Preset[]).map((p) => (
        <button key={p} onClick={() => onPreset(p)} aria-pressed={preset === p}
          className={cn('rounded-md border px-3 py-1.5 text-sm', preset === p ? 'border-brown bg-brown text-cream' : 'border-champagne bg-cream hover:bg-champagne/40')}>{PRESET_LABEL[p]}</button>
      ))}
      {preset === 'custom' && (
        <>
          <Input type="date" aria-label="From date" className="w-40" value={from} onChange={(e) => onCustom(e.target.value, to)} />
          <Input type="date" aria-label="To date" className="w-40" value={to} onChange={(e) => onCustom(from, e.target.value)} />
        </>
      )}
    </div>
  );
}
