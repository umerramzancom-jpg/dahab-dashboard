'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Workflow } from 'lucide-react';
import { STARTERS, TRIGGERS } from '@/lib/automation/steps';
import type { WorkflowRow, WorkflowStats } from '@/lib/automation/load';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/input';

const BADGE: Record<string, string> = { active: 'bg-green-100 text-green-900', paused: 'bg-amber-100 text-amber-900', draft: 'bg-champagne text-charcoal' };
const trig = (w: WorkflowRow) => TRIGGERS.find((t) => t.key === w.trigger)?.label ?? w.trigger;

export function AutomationsClient({ projectId, workflows, needsMigration, error }: { projectId: string; workflows: (WorkflowRow & { stats: WorkflowStats | null })[]; needsMigration: boolean; error: string | null }) {
  const router = useRouter(), toast = useToast(), { href } = useProject();
  const [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState<string | null>(null);
  const [create] = usePending(async (starter?: string) => {
    setErr(null); setBusy(starter ?? 'blank');
    try {
      const r = await fetch('/api/automations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'create', projectId, starter }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? 'The request failed');
      toast.success('Automation created. Finish the steps, then switch it on.'); router.push(href(`/automations/${j.id}`));
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  });
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="font-serif text-3xl text-brown">Automations</h1>
        <p className="mt-1 max-w-2xl text-sm text-charcoal/70">Messages that go out by themselves when something happens: a new customer, an order status change, a left cart. Only customers who agreed to receive them are messaged.</p></div>
        <Button onClick={() => create(undefined)} loading={busy === 'blank'} disabled={needsMigration}>New automation</Button></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0017_automations.sql</strong> in the Supabase SQL editor first, then reload this page.</Notice>}

      <Card className="overflow-x-auto p-0">
        {workflows.length === 0 ? <EmptyState icon={<Workflow size={22} />} title="No automations yet">Start from a ready-made automation below, or create a blank one.</EmptyState> : (
          <table className="w-full min-w-[720px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-3">Automation</th><th className="p-3">Starts when</th><th className="p-3">Status</th><th className="p-3 text-right">Running</th><th className="p-3 text-right">Done</th><th className="p-3 text-right">Failed</th><th className="p-3">Last started</th></tr></thead>
            <tbody>{workflows.map((w) => (
              <tr key={w.id} className="border-b border-champagne/60 last:border-0"><td className="p-3 font-medium"><Link className="underline-offset-2 hover:underline" href={href(`/automations/${w.id}`)}>{w.name}</Link></td><td className="p-3">{trig(w)}</td>
                <td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs ${BADGE[w.status]}`}>{w.status === 'active' ? 'On' : w.status === 'paused' ? 'Paused' : 'Draft'}</span></td>
                <td className="p-3 text-right">{w.stats?.active ?? 0}</td><td className="p-3 text-right">{w.stats?.completed ?? 0}</td><td className={`p-3 text-right ${w.stats?.failed ? 'text-red-800' : ''}`}>{w.stats?.failed ?? 0}</td>
                <td className="p-3 text-charcoal/70">{w.stats?.last_run ? new Date(w.stats.last_run).toLocaleString() : '-'}</td></tr>))}</tbody></table>)}
      </Card>

      <section><h2 className="mb-2 font-serif text-xl text-brown">Ready-made automations</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{STARTERS.map((s) => (
          <Card key={s.key} className="flex flex-col justify-between gap-3 p-4"><div><p className="font-medium">{s.name}</p><p className="mt-1 text-xs text-charcoal/70">{s.description}</p>{s.note && <p className="mt-1 text-xs text-charcoal/60">{s.note}</p>}{!s.available && <p className="mt-1 text-xs text-red-800">{s.unavailable}</p>}</div>
            <Button variant="outline" disabled={!s.available || needsMigration} loading={busy === s.key} onClick={() => create(s.key)}>Use this</Button></Card>))}</div></section>
    </div>);
}
