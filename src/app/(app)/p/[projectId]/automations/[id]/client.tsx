'use client';
import { Fragment, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { CHECKS, STATUS_GROUPS, TRIGGERS, type Step } from '@/lib/automation/steps';
import type { RunRow, WorkflowRow } from '@/lib/automation/load';
import { VARIABLES } from '@/lib/email/render';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';
import { useConfirm } from '@/components/confirm';

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/automations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
const SELECT = 'h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm';
const RUN_LABEL: Record<string, string> = { active: 'Running', completed: 'Done', stopped: 'Stopped', failed: 'Failed', baseline: 'Existing member, not messaged' };
const RUN_BADGE: Record<string, string> = { active: 'bg-blue-100 text-blue-900', completed: 'bg-green-100 text-green-900', stopped: 'bg-champagne text-charcoal', failed: 'bg-red-100 text-red-900', baseline: 'bg-champagne text-charcoal' };
const units = (m: number): [number, 'minutes' | 'hours' | 'days'] => (m % 1440 === 0 ? [m / 1440, 'days'] : m % 60 === 0 ? [m / 60, 'hours'] : [m, 'minutes']);
const MULT = { minutes: 1, hours: 60, days: 1440 };

interface Props {
  projectId: string; workflow: WorkflowRow; runs: RunRow[]; emailTemplates: { id: string; name: string; kind: string }[];
  waTemplates: { id: string; name: string; language: string; status: string; supported: boolean; category: string; param_count: number }[]; segments: { key: string; name: string }[];
}

function StepEditor({ step, onChange, emailTemplates, waTemplates, isTx }: { step: Step; onChange: (s: Step) => void; emailTemplates: Props['emailTemplates']; waTemplates: Props['waTemplates']; isTx: boolean }) {
  const { href } = useProject();
  if (step.type === 'wait') {
    const [n, u] = units(step.minutes);
    return <div className="flex flex-wrap items-center gap-2 text-sm"><span>Wait</span><Input aria-label="Wait amount" type="number" min={1} className="w-24" value={n} onChange={(e) => onChange({ ...step, minutes: Math.max(1, Math.round(Number(e.target.value) || 1)) * MULT[u] })} />
      <select aria-label="Wait unit" className="h-10 rounded-md border border-champagne bg-cream px-2" value={u} onChange={(e) => onChange({ ...step, minutes: n * MULT[e.target.value as keyof typeof MULT] })}><option value="minutes">minutes</option><option value="hours">hours</option><option value="days">days</option></select></div>;
  }
  if (step.type === 'condition') {
    const c = CHECKS.find((x) => x.key === step.check);
    return <div className="grid gap-2 sm:grid-cols-3 text-sm"><select aria-label="Condition" className={`${SELECT} sm:col-span-2`} value={step.check} onChange={(e) => onChange({ ...step, check: e.target.value as typeof step.check, value: CHECKS.find((x) => x.key === e.target.value)?.needsValue ? step.value ?? 1 : undefined })}>{CHECKS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
      {c?.needsValue ? <Input aria-label="Number" type="number" min={0} value={step.value ?? 1} onChange={(e) => onChange({ ...step, value: Math.max(0, Math.round(Number(e.target.value) || 0)) })} /> : <span />}
      <label className="sm:col-span-3 flex items-center gap-2">If not true<select aria-label="If not true" className="h-10 rounded-md border border-champagne bg-cream px-2" value={step.on_false} onChange={(e) => onChange({ ...step, on_false: e.target.value as 'stop' | 'skip_next' })}><option value="stop">stop the automation for this customer</option><option value="skip_next">skip the next step</option></select></label></div>;
  }
  if (step.type === 'email') {
    const list = emailTemplates.filter((t) => (step.purpose === 'transactional' ? t.kind === 'transactional' : t.kind === 'promotional') || t.id === step.template_id);
    return <div className="grid gap-2 sm:grid-cols-3 text-sm"><select aria-label="Email template" className={`${SELECT} sm:col-span-2`} value={step.template_id} onChange={(e) => onChange({ ...step, template_id: e.target.value })}><option value="">Choose an email template</option>{list.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
      <select aria-label="Email type" className={SELECT} value={step.purpose} onChange={(e) => onChange({ ...step, purpose: e.target.value as 'promotional' | 'transactional', template_id: '' })}><option value="promotional">Marketing (needs consent)</option>{isTx && <option value="transactional">Order update</option>}</select>{list.length === 0 && <p className="sm:col-span-3 rounded-md bg-champagne/30 p-2 text-xs text-charcoal/80">No {step.purpose === 'transactional' ? 'order update' : 'marketing'} email template yet. <Link className="underline" href={href('/email/templates')}>Create one in Email templates</Link>, then come back and pick it here.</p>}</div>;
  }
  const t = waTemplates.find((x) => x.id === step.template_id);
  return <div className="space-y-2 text-sm"><select aria-label="WhatsApp template" className={SELECT} value={step.template_id} onChange={(e) => { const n = waTemplates.find((x) => x.id === e.target.value); onChange({ ...step, template_id: e.target.value, params: Array.from({ length: n?.param_count ?? 0 }, (_, i) => step.params[i] ?? '') }); }}>
    <option value="">Choose an approved template</option>{waTemplates.filter((x) => (x.status === 'APPROVED' && x.supported) || x.id === step.template_id).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.language}, {x.category.toLowerCase()}){x.status === 'APPROVED' ? '' : ' - not approved'}</option>)}</select>
    {!waTemplates.some((x) => x.status === 'APPROVED' && x.supported) && <p className="rounded-md bg-champagne/30 p-2 text-xs text-charcoal/80">No approved WhatsApp template yet. WhatsApp templates are written in WhatsApp Manager and approved by Meta (usually within hours). Then press Sync templates in <Link className="underline" href={href('/whatsapp/templates')}>WA templates</Link> and it will appear here.</p>}
    {t && t.param_count > 0 && <div className="grid gap-2 sm:grid-cols-2">{Array.from({ length: t.param_count }, (_, i) => <label key={i} className="block text-xs"><span className="mb-1 block text-charcoal/70">Fills {`{{${i + 1}}}`}</span><Input list="auto-vars" maxLength={200} placeholder="{{customer_name}}" value={step.params[i] ?? ''} onChange={(e) => { const p = [...step.params]; p[i] = e.target.value; onChange({ ...step, params: p }); }} /></label>)}</div>}</div>;
}

export function EditorClient({ projectId, workflow: w, runs, emailTemplates, waTemplates, segments }: Props) {
  const ask = useConfirm();
  const router = useRouter(), toast = useToast(), { href } = useProject();
  const [name, setName] = useState(w.name), [trigger, setTrigger] = useState<string>(w.trigger), [tv, setTv] = useState<string | null>(w.trigger_value), [cap, setCap] = useState(w.cap_days), [steps, setSteps] = useState<Step[]>(w.steps);
  const [err, setErr] = useState<string | null>(null), [warn, setWarn] = useState<string[]>([]), [open, setOpen] = useState<string | null>(null);
  const live = w.status === 'active', isTx = trigger === 'order_placed' || trigger === 'order_status';
  const body = { id: w.id, name, trigger, trigger_value: tv, cap_days: cap, steps };
  const run = (fn: () => Promise<void>) => async () => { setErr(null); try { await fn(); } catch (e) { setErr((e as Error).message); } };
  const [save, saving] = usePending(run(async () => { await post({ action: 'save', ...body }); toast.success('Saved.'); router.refresh(); }));
  const setStatus = (status: string) => async () => { await post({ action: 'save', ...body }); const r = await post<{ warnings: string[] }>({ action: 'status', id: w.id, status }); setWarn(r.warnings); toast.success(status === 'active' ? 'Automation is on.' : status === 'paused' ? 'Automation paused.' : 'Moved back to draft.'); router.refresh(); };
  const [turnOn, turningOn] = usePending(run(setStatus('active'))), [pause, pausing] = usePending(run(setStatus('paused'))), [draft, drafting] = usePending(run(setStatus('draft')));
  const [remove, removing] = usePending(run(async () => { if (!(await ask('Delete this automation and its history?'))) return; await post({ action: 'delete', id: w.id }); router.push(href('/automations')); }));
  const [act, acting] = usePending(async (a: 'retry' | 'stop', runId: string) => { setErr(null); try { await post({ action: a, runId }); toast.success(a === 'retry' ? 'Run queued again.' : 'Run stopped.'); router.refresh(); } catch (e) { setErr((e as Error).message); } });
  const set = (i: number, s: Step) => setSteps((a) => a.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: -1 | 1) => setSteps((a) => { const n = [...a], j = i + d; if (j < 0 || j >= n.length) return a; [n[i], n[j]] = [n[j], n[i]]; return n; });
  const add = (type: Step['type']) => setSteps((a) => [...a, type === 'wait' ? { type, minutes: 60 } : type === 'condition' ? { type, check: 'no_purchase_since_trigger', on_false: 'stop' } : type === 'email' ? { type, template_id: '', purpose: 'promotional' } : { type, template_id: '', params: [] }]);
  const changeTrigger = (t: string) => { setTrigger(t); setTv(t === 'order_status' ? 'completed' : t === 'segment_entered' ? segments[0]?.key ?? null : null); };
  const label: Record<string, string> = { wait: 'Wait', condition: 'Only continue if', email: 'Send email', whatsapp: 'Send WhatsApp' };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><Link href={href('/automations')} className="text-xs text-charcoal/60 underline">All automations</Link><h1 className="font-serif text-3xl text-brown">{w.name}</h1>
        <p className="mt-1 text-sm text-charcoal/70">{w.status === 'active' ? 'On. New events start it automatically.' : w.status === 'paused' ? 'Paused. Customers already inside it wait.' : 'Draft. Nothing is sent until you switch it on.'}</p></div>
        <div className="flex flex-wrap gap-2">{live ? <Button variant="outline" onClick={pause} loading={pausing}>Pause</Button> : <Button onClick={turnOn} loading={turningOn}>{w.status === 'paused' ? 'Resume' : 'Switch on'}</Button>}{w.status === 'paused' && <Button variant="outline" onClick={draft} loading={drafting}>Back to draft</Button>}</div></div>
      {err && <Notice kind="error">{err}</Notice>}
      {warn.map((m) => <Notice key={m} kind="error">{m}</Notice>)}
      <datalist id="auto-vars">{VARIABLES.map((v) => <option key={v.name} value={`{{${v.name}}}`} />)}</datalist>

      <Card className="space-y-3 p-4">
        <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Name</span><Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
        <div className="grid gap-3 sm:grid-cols-2"><label className="block text-sm"><span className="mb-1 block text-charcoal/70">Starts when</span><select aria-label="Trigger" className={SELECT} value={trigger} disabled={live} onChange={(e) => changeTrigger(e.target.value)}>{TRIGGERS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></label>
          {trigger === 'order_status' && <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Order status</span><select aria-label="Order status" className={SELECT} value={tv ?? ''} disabled={live} onChange={(e) => setTv(e.target.value)}>{STATUS_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}</select></label>}
          {trigger === 'segment_entered' && <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Segment</span><select aria-label="Segment" className={SELECT} value={tv ?? ''} disabled={live} onChange={(e) => setTv(e.target.value)}>{segments.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}</select></label>}</div>
        <p className="text-xs text-charcoal/60">{TRIGGERS.find((t) => t.key === trigger)?.hint}{live && ' Switch it off to change what starts it.'}</p>
        <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Do not start again for the same customer within (days, 0 = no limit)</span><Input type="number" min={0} max={365} className="w-28" value={cap} onChange={(e) => setCap(Math.min(365, Math.max(0, Math.round(Number(e.target.value) || 0))))} /></label>
      </Card>

      <section className="space-y-2"><h2 className="font-serif text-xl text-brown">Steps</h2>
        {steps.length === 0 && <p className="text-sm text-charcoal/70">No steps yet. Add at least one email or WhatsApp message.</p>}
        {steps.map((s, i) => (
          <Card key={i} className="space-y-2 p-3"><div className="flex items-center justify-between"><p className="text-sm font-medium">{i + 1}. {label[s.type]}</p>
            <div className="flex gap-1"><Button variant="outline" aria-label="Move up" onClick={() => move(i, -1)} disabled={i === 0}><ArrowUp size={14} /></Button><Button variant="outline" aria-label="Move down" onClick={() => move(i, 1)} disabled={i === steps.length - 1}><ArrowDown size={14} /></Button><Button variant="outline" aria-label="Remove step" onClick={() => setSteps((a) => a.filter((_, j) => j !== i))}><Trash2 size={14} /></Button></div></div>
            <StepEditor step={s} onChange={(n) => set(i, n)} emailTemplates={emailTemplates} waTemplates={waTemplates} isTx={isTx} /></Card>))}
        <div className="flex flex-wrap gap-2">{steps.length < 10 && (['email', 'whatsapp', 'wait', 'condition'] as const).map((t) => <Button key={t} variant="outline" onClick={() => add(t)}>Add: {label[t].toLowerCase()}</Button>)}</div>
        <p className="text-xs text-charcoal/60">The last step must be a message. Customers who have not agreed to marketing are skipped, and the skip is recorded in the history.</p>
      </section>
      <div className="flex flex-wrap gap-2"><Button onClick={save} loading={saving}>Save</Button><Button variant="outline" onClick={remove} loading={removing}>Delete</Button></div>

      <section className="space-y-2"><h2 className="font-serif text-xl text-brown">History</h2>
        <Card className="overflow-x-auto p-0">{runs.length === 0 ? <p className="p-4 text-sm text-charcoal/70">Nothing has run yet.</p> : (
          <table className="w-full min-w-[640px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-3">Customer</th><th className="p-3">Status</th><th className="p-3">Step</th><th className="p-3">Started</th><th className="p-3">Detail</th><th className="p-3" /></tr></thead>
            <tbody>{runs.map((r) => (<Fragment key={r.id}>
              <tr key={r.id} className="border-b border-champagne/60 align-top">
                <td className="p-3">{r.customer_name ?? '-'}</td><td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs ${RUN_BADGE[r.status] ?? ''}`}>{RUN_LABEL[r.status] ?? r.status}</span></td>
                <td className="p-3">{r.status === 'baseline' ? '-' : `${Math.min(r.step_index + 1, steps.length)} of ${steps.length}`}{r.status === 'active' && r.next_run_at && <div className="text-xs text-charcoal/60">next {new Date(r.next_run_at).toLocaleString()}</div>}</td>
                <td className="p-3 text-charcoal/70">{new Date(r.started_at).toLocaleString()}</td>
                <td className="p-3 text-xs">{r.last_error && <span className="text-red-800">{r.last_error}</span>}{r.stop_reason && <span className="text-charcoal/70">{r.stop_reason.replace(/_/g, ' ')}</span>}{r.logs.length > 0 && <button className="ml-2 underline" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? 'Hide log' : 'Log'}</button>}</td>
                <td className="p-3 text-right">{r.status === 'failed' && <Button variant="outline" loading={acting} onClick={() => act('retry', r.id)}>Retry</Button>}{r.status === 'active' && <Button variant="outline" loading={acting} onClick={() => act('stop', r.id)}>Stop</Button>}</td></tr>
              {open === r.id && <tr key={r.id + 'l'} className="border-b border-champagne/60 bg-champagne/20"><td colSpan={6} className="p-3"><ul className="space-y-1 text-xs">{r.logs.map((l, k) => <li key={k}><span className="text-charcoal/60">{new Date(l.created_at).toLocaleString()}</span> step {l.step_index + 1}, {l.kind}: <strong>{l.outcome}</strong>{l.detail ? ` - ${l.detail}` : ''}</li>)}</ul></td></tr>}</Fragment>))}</tbody></table>)}</Card></section>
    </div>);
}
