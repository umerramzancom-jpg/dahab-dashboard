'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, Circle, X } from 'lucide-react';
import type { SetupStep } from '@/lib/setup/load';
import { useProject } from '@/components/project-context';
import { Card } from '@/components/ui/card';

const KEY = (id: string) => `andaza-setup-hidden-${id}`;
/** A short to-do list on the dashboard that disappears once everything is done (or when the owner hides it). */
export function SetupChecklist({ projectId, steps }: { projectId: string; steps: SetupStep[] }) {
  const { href } = useProject();
  const [hidden, setHidden] = useState(true);
  useEffect(() => { try { setHidden(localStorage.getItem(KEY(projectId)) === '1'); } catch { setHidden(false); } }, [projectId]);
  const done = steps.filter((s) => s.done).length;
  if (hidden || done === steps.length) return null;
  const next = steps.find((s) => !s.done);
  return (
    <Card className="mb-5 p-4">
      <div className="flex items-start justify-between gap-3">
        <div><h2 className="font-medium">Finish setting up ({done} of {steps.length} done)</h2><p className="mt-0.5 text-sm text-charcoal/70">Do these in order. Each one takes a few minutes.</p></div>
        <button aria-label="Hide this checklist" title="Hide" className="rounded-md p-1 text-charcoal/60 hover:bg-champagne/40" onClick={() => { setHidden(true); try { localStorage.setItem(KEY(projectId), '1'); } catch { /* the checklist just comes back next visit */ } }}><X size={16} /></button>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-champagne/60" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done} aria-label="Setup progress"><div className="h-full bg-brown" style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ol className="mt-3 space-y-2">
        {steps.map((s) => (
          <li key={s.key} className="flex items-start gap-2.5 text-sm">
            <span className={s.done ? 'mt-0.5 text-green-700' : 'mt-0.5 text-charcoal/40'} aria-hidden>{s.done ? <Check size={16} /> : <Circle size={16} />}</span>
            <div className="min-w-0 flex-1"><span className={s.done ? 'text-charcoal/60 line-through' : 'font-medium'}>{s.title}</span><span className="sr-only">{s.done ? ' (done)' : ' (to do)'}</span>{!s.done && <p className="text-xs text-charcoal/70">{s.hint}</p>}</div>
            {s === next && <Link href={href(`/${s.slug}`)} className="shrink-0 rounded-md bg-brown px-3 py-1.5 text-xs text-cream hover:opacity-90">{s.action}</Link>}
          </li>))}
      </ol>
    </Card>);
}
