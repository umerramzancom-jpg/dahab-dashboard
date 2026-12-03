'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Pencil, Plus, Trash2, Users, X } from 'lucide-react';
import { FIELDS, OP_LABEL, opsFor, validateSegment, type DefaultSegment, type Op, type Rule } from '@/lib/crm/segments';
import type { CustomSegment } from '@/lib/crm/segment-data';
import { createClient } from '@/lib/supabase/client';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Notice } from '@/components/ui/input';

interface Props { userId: string; projectId: string; needsMigration: boolean; error: string | null; total: number; defaults: (DefaultSegment & { count: number })[]; custom: (CustomSegment & { count: number })[] }
const sel = 'h-10 rounded-md border border-champagne bg-cream px-2 text-sm';
const blank = (): Rule => ({ field: 'total_spend', op: 'gte', value: '' });
const describe = (s: { match: string; rules: Rule[] }) => s.rules.map((r) => `${FIELDS[r.field]?.label ?? r.field} ${OP_LABEL[r.op] ?? r.op} ${FIELDS[r.field]?.choices?.find((c) => c.value === r.value)?.label ?? r.value}`).join(s.match === 'all' ? ' AND ' : ' OR ');

export function SegmentsClient({ userId, projectId, needsMigration, error, total, defaults, custom }: Props) {
  const router = useRouter();
  const { href } = useProject();
  const toast = useToast();
  const [editing, setEditing] = useState<{ id: string | null; name: string; description: string; match: 'all' | 'any'; rules: Rule[] } | null>(null);
  const [err, setErr] = useState<string | null>(null), [removing, setRemoving] = useState<string | null>(null);

  const [save, saving] = usePending(async () => {
    if (!editing) return; setErr(null);
    const name = editing.name.trim();
    if (!name) return setErr('Give the segment a name.');
    const bad = validateSegment({ match: editing.match, rules: editing.rules }); if (bad) return setErr(bad);
    const body = { name, description: editing.description.trim() || null, match: editing.match, rules: editing.rules.map((r) => ({ field: r.field, op: r.op, value: FIELDS[r.field].kind === 'number' || FIELDS[r.field].kind === 'money' ? Number(r.value) : String(r.value).trim() })) };
    const q = createClient().from('customer_segments');
    const { error: e } = editing.id ? await q.update(body).eq('id', editing.id) : await q.insert({ ...body, user_id: userId, project_id: projectId });
    if (e) return setErr(/duplicate|unique/i.test(e.message) ? 'You already have a segment with that name.' : e.message);
    toast.success(editing.id ? 'Segment updated.' : 'Segment created.'); setEditing(null); router.refresh();
  });
  const [del, deleting] = usePending(async () => {
    if (!removing) return;
    const { error: e } = await createClient().from('customer_segments').delete().eq('id', removing);
    if (e) return setErr(e.message);
    toast.success('Segment deleted.'); setRemoving(null); router.refresh();
  });
  const setRule = (i: number, p: Partial<Rule>) => setEditing((s) => s && ({ ...s, rules: s.rules.map((r, k) => (k === i ? { ...r, ...p } : r)) }));

  if (needsMigration) return (
    <div className="mx-auto max-w-3xl space-y-4"><h1 className="font-serif text-3xl text-brown">Segments</h1>
      <Card><EmptyState icon={<Users size={22} />} title="One database update is needed">Run migrations <code>0012_customers.sql</code> and <code>0013_segments.sql</code> in the Supabase SQL editor, then reload this page.</EmptyState></Card></div>);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link href={href('/customers')} className="inline-flex items-center gap-1 text-sm text-brown hover:underline"><ArrowLeft size={14} />All customers</Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="font-serif text-3xl text-brown">Segments</h1><p className="mt-1 text-sm text-charcoal/70">Groups of customers that update by themselves whenever orders change. {total} active customers.</p></div>
        <Button onClick={() => { setErr(null); setEditing({ id: null, name: '', description: '', match: 'all', rules: [blank()] }); }}><Plus size={16} />New segment</Button>
      </div>
      {err && !editing && <Notice kind="error">{err}</Notice>}
      {error && <Notice kind="error">{error}</Notice>}

      {editing && (
        <Card className="space-y-4">
          <div className="flex items-start justify-between"><h2 className="font-medium">{editing.id ? 'Edit segment' : 'New segment'}</h2><button type="button" aria-label="Close" onClick={() => setEditing(null)}><X size={18} /></button></div>
          <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm"><span className="mb-1 block font-medium">Name</span><Input value={editing.name} maxLength={80} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Lahore big spenders" /></label>
            <label className="text-sm"><span className="mb-1 block font-medium">Description (optional)</span><Input value={editing.description} maxLength={300} onChange={(e) => setEditing({ ...editing, description: e.target.value })} /></label></div>
          <div className="flex flex-wrap items-center gap-2 text-sm">Customers must match <select aria-label="Match" className={sel} value={editing.match} onChange={(e) => setEditing({ ...editing, match: e.target.value as 'all' | 'any' })}><option value="all">all of these rules (AND)</option><option value="any">any of these rules (OR)</option></select></div>
          <div className="space-y-2">
            {editing.rules.map((r, i) => {
              const f = FIELDS[r.field];
              return (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <select aria-label={`Rule ${i + 1} field`} className={sel} value={r.field} onChange={(e) => setRule(i, { field: e.target.value, op: opsFor(e.target.value)[0], value: '' })}>{Object.entries(FIELDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
                  <select aria-label={`Rule ${i + 1} comparison`} className={sel} value={r.op} onChange={(e) => setRule(i, { op: e.target.value as Op })}>{opsFor(r.field).map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}</select>
                  {f.kind === 'choice' ? <select aria-label={`Rule ${i + 1} value`} className={sel} value={String(r.value)} onChange={(e) => setRule(i, { value: e.target.value })}><option value="">Choose…</option>{f.choices!.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>
                    : <Input aria-label={`Rule ${i + 1} value`} className="w-48" type={f.kind === 'date' ? 'date' : f.kind === 'number' || f.kind === 'money' ? 'number' : 'text'} value={String(r.value)} onChange={(e) => setRule(i, { value: e.target.value })} />}
                  {editing.rules.length > 1 && <button type="button" aria-label={`Remove rule ${i + 1}`} className="rounded p-2 hover:bg-champagne/40" onClick={() => setEditing({ ...editing, rules: editing.rules.filter((_, k) => k !== i) })}><X size={14} /></button>}
                  {f.note && <span className="w-full text-xs text-charcoal/60">{f.note}</span>}
                </div>);
            })}
            {editing.rules.length < 20 && <Button variant="outline" className="h-9" onClick={() => setEditing({ ...editing, rules: [...editing.rules, blank()] })}><Plus size={14} />Add rule</Button>}
          </div>
          {err && <Notice kind="error">{err}</Notice>}
          <div className="flex gap-2"><Button onClick={save} loading={saving}>{editing.id ? 'Save changes' : 'Create segment'}</Button><Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button></div>
        </Card>)}

      <div>
        <h2 className="mb-2 font-medium">Your segments</h2>
        {custom.length === 0 ? <Card><p className="text-sm text-charcoal/70">No custom segments yet. Create one to group customers by spending, city, products bought, tags and more.</p></Card> : (
          <div className="grid gap-3 sm:grid-cols-2">{custom.map((s) => (
            <Card key={s.id} className="space-y-2 p-4"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="truncate font-medium">{s.name}</p><p className="text-xs text-charcoal/60">{s.count} customers</p></div>
              <div className="flex shrink-0"><button type="button" aria-label={`Edit ${s.name}`} className="rounded p-2 hover:bg-champagne/40" onClick={() => { setErr(null); setEditing({ id: s.id, name: s.name, description: s.description ?? '', match: s.match, rules: s.rules.map((r) => ({ ...r })) }); }}><Pencil size={15} /></button>
                <button type="button" aria-label={`Delete ${s.name}`} className="rounded p-2 hover:bg-champagne/40" onClick={() => setRemoving(s.id)}><Trash2 size={15} /></button></div></div>
              <p className="text-xs text-charcoal/70">{describe(s)}</p>
              {removing === s.id && <div role="alertdialog" aria-label="Confirm delete" className="space-y-2 rounded-md border border-red-300 bg-red-50 p-2 text-sm text-red-900"><p>Delete this segment? Customers are not affected.</p><div className="flex gap-2"><Button className="h-9 bg-red-800 hover:bg-red-800/90" onClick={del} loading={deleting}>Delete</Button><Button variant="outline" className="h-9" onClick={() => setRemoving(null)}>Cancel</Button></div></div>}
              <Link href={href(`/customers?segment=custom:${s.id}`)} className="text-sm text-brown underline-offset-2 hover:underline">View customers</Link></Card>))}</div>)}
      </div>

      <div>
        <h2 className="mb-2 font-medium">Built-in segments</h2>
        <Card className="p-0"><ul className="divide-y divide-champagne/60">{defaults.map((d) => (
          <li key={d.key} className="flex flex-wrap items-center justify-between gap-2 p-4"><div className="min-w-0"><p className="font-medium">{d.name}</p><p className="text-xs text-charcoal/60">{d.available ? d.rule : `${d.rule}. ${d.unavailableReason}.`}</p></div>
            {d.available ? <div className="flex items-center gap-3 text-sm"><span className="text-charcoal/70">{d.count}</span><Link href={href(`/customers?segment=${d.key}`)} className="text-brown underline-offset-2 hover:underline">View</Link></div> : <span className="text-xs text-charcoal/50">Not available yet</span>}</li>))}</ul></Card>
        <p className="mt-2 text-xs text-charcoal/60">Customers can be in several segments at once. Only delivered and paid orders count as purchases. Archived customers are in no segment.</p>
      </div>
    </div>
  );
}
