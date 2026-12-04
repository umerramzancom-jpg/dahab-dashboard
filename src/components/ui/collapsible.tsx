'use client';
import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/** A section that stays folded once everything is set up. The content stays mounted while folded, so a half-edited form is not lost. */
export function Collapsible({ title, summary, defaultOpen = false, children }: { title: string; summary?: React.ReactNode; defaultOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen), id = useId();
  return (
    <section className="rounded-lg border border-champagne bg-cream">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between gap-3 rounded-lg p-4 text-left hover:bg-champagne/20">
        <span className="min-w-0"><span className="block font-medium">{title}</span>{summary && <span className="mt-0.5 block text-xs text-charcoal/70">{summary}</span>}</span>
        <ChevronDown size={18} className={cn('shrink-0 text-charcoal/60 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      <div id={id} hidden={!open} className="space-y-5 border-t border-champagne p-4">{children}</div>
    </section>);
}
