'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Mail, Pencil, Trash2 } from 'lucide-react';
import { STARTERS } from '@/lib/email/starters';
import { TX_EVENTS } from '@/lib/email/transactional';
import { unknownVariables } from '@/lib/email/render';
import type { TemplateRow } from '@/lib/email/load';
import { createClient } from '@/lib/supabase/client';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { EmailPreview, VariableChips } from '@/components/email-preview';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Notice } from '@/components/ui/input';
import { useConfirm } from '@/components/confirm';

interface Draft { id: string | null; name: string; kind: 'transactional' | 'promotional'; event: string | null; subject: string; body: string; button_text: string; button_url: string }
const blank = (kind: Draft['kind'], event: string | null = null): Draft => ({ id: null, name: '', kind, event, subject: '', body: '', button_text: '', button_url: '' });
const area = 'w-full rounded-md border border-champagne bg-cream px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-dusty';

export function TemplatesClient({ userId, projectId, storeName, postal, connected, templates, needsMigration, error }: { userId: string; projectId: string; storeName: string; postal: string | null; connected: boolean; templates: TemplateRow[]; needsMigration: boolean; error: string | null }) {
  const ask = useConfirm();
  const router = useRouter(), toast = useToast(), { href } = useProject();
  const [edit, setEdit] = useState<Draft | null>(null), [err, setErr] = useState<string | null>(null), [testTo, setTestTo] = useState('');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const supabase = createClient();
  const byEvent = new Map(templates.filter((t) => t.event).map((t) => [t.event!, t])), promo = templates.filter((t) => t.kind === 'promotional');

  const [addStarters, adding] = usePending(async () => {
    setErr(null);
    const have = new Set(templates.map((t) => (t.event ? `e:${t.event}` : `n:${t.name.toLowerCase()}`)));
    const rows = STARTERS.filter((s) => !have.has(s.event ? `e:${s.event}` : `n:${s.name.toLowerCase()}`)).map((s) => ({ user_id: userId, project_id: projectId, name: s.name, kind: s.kind, event: s.event ?? null, subject: s.subject, body: s.body, button_text: s.button_text ?? null, button_url: s.button_url ?? null, enabled: false }));
    if (rows.length === 0) { toast.success('You already have all the starter templates.'); return; }
    const { error: e } = await supabase.from('email_templates').insert(rows);
    if (e) { setErr(e.message); return; }
    toast.success(`${rows.length} starter templates added. Order emails stay switched off until you turn them on.`); router.refresh();
  });
  const [save, saving] = usePending(async () => {
    if (!edit) return; setErr(null);
    const bad = unknownVariables(edit.subject, edit.body, edit.button_text, edit.button_url);
    if (bad.length) { setErr(`These variables are not recognised: ${bad.map((b) => `{{${b}}}`).join(', ')}.`); return; }
    const row = { name: edit.name.trim() || (edit.event ? TX_EVENTS.find((x) => x.event === edit.event)?.label ?? 'Template' : ''), subject: edit.subject.trim(), body: edit.body, button_text: edit.button_text.trim() || null, button_url: edit.button_url.trim() || null };
    if (!row.name) { setErr('Give the template a name.'); return; }
    const { error: e } = edit.id ? await supabase.from('email_templates').update(row).eq('id', edit.id) : await supabase.from('email_templates').insert({ ...row, user_id: userId, project_id: projectId, kind: edit.kind, event: edit.event, enabled: false });
    if (e) { setErr(/duplicate|unique/i.test(e.message) ? 'A template with that name already exists.' : e.message); return; }
    toast.success('Template saved.'); setEdit(null); router.refresh();
  });
  const toggle = async (t: TemplateRow, on: boolean) => {
    if (on && !connected) { setErr('Connect your email provider first (Email settings), then switch order emails on.'); return; }
    const { error: e } = await supabase.from('email_templates').update({ enabled: on }).eq('id', t.id);
    if (e) setErr(e.message); else { toast.success(on ? `"${t.name}" is on. It will be sent for new orders.` : `"${t.name}" is off.`); router.refresh(); }
  };
  const remove = async (t: TemplateRow) => { if (!(await ask(`Delete "${t.name}"?`))) return; const { error: e } = await supabase.from('email_templates').delete().eq('id', t.id); if (e) setErr(e.message); else { toast.success('Template deleted.'); router.refresh(); } };
  const useIn = async (t: TemplateRow) => {
    const { data, error: e } = await supabase.from('email_campaigns').insert({ user_id: userId, project_id: projectId, name: `${t.name} campaign`, template_id: t.id, subject: t.subject, body: t.body, button_text: t.button_text, button_url: t.button_url }).select('id').single();
    if (e || !data) setErr(e?.message ?? 'Could not create the campaign'); else router.push(href(`/email/campaigns/${data.id}`));
  };
  const [sendTest, testing] = usePending(async () => {
    if (!edit) return; setErr(null);
    const r = await fetch('/api/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'test', projectId, to: testTo, subject: edit.subject, body: edit.body, buttonText: edit.button_text, buttonUrl: edit.button_url, promotional: edit.kind === 'promotional' }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) setErr(j.error ?? 'The test could not be sent.'); else toast.success('Test email sent.');
  });
  const insert = (v: string) => { const el = bodyRef.current; if (!el || !edit) return; const s = el.selectionStart ?? edit.body.length, e = el.selectionEnd ?? s; setEdit({ ...edit, body: edit.body.slice(0, s) + v + edit.body.slice(e) }); };
  const open = (t: TemplateRow) => setEdit({ id: t.id, name: t.name, kind: t.kind, event: t.event, subject: t.subject, body: t.body, button_text: t.button_text ?? '', button_url: t.button_url ?? '' });

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="font-serif text-3xl text-brown">Email templates</h1>
        <p className="mt-1 text-sm text-charcoal/70">Write once, use with variables such as <code>{'{{customer_name}}'}</code> and <code>{'{{order_id}}'}</code>. Order emails go out automatically; promotional templates are used in campaigns.</p></div>
        <Button variant="outline" onClick={addStarters} loading={adding}>Add starter templates</Button></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0015_email.sql</strong> in the Supabase SQL editor first.</Notice>}
      {!connected && !needsMigration && <Notice kind="error">Email is not connected yet. <Link className="underline" href={href('/email/settings')}>Connect it in Email settings</Link> to send anything.</Notice>}

      {edit && (
        <Card className="space-y-3"><h2 className="font-medium">{edit.id ? 'Edit template' : 'New template'}{edit.event ? `: ${TX_EVENTS.find((x) => x.event === edit.event)?.label}` : ''}</h2>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              {!edit.event && <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Template name</span><Input value={edit.name} maxLength={80} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>}
              <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Subject</span><Input value={edit.subject} maxLength={200} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} /></label>
              <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Message</span><textarea ref={bodyRef} className={area} rows={9} maxLength={20000} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label>
              <VariableChips onPick={insert} />
              <div className="grid gap-3 sm:grid-cols-2"><label className="block text-sm"><span className="mb-1 block text-charcoal/70">Button text (optional)</span><Input value={edit.button_text} maxLength={40} onChange={(e) => setEdit({ ...edit, button_text: e.target.value })} /></label>
                <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Button link</span><Input value={edit.button_url} placeholder="https://… or {{cart_url}}" onChange={(e) => setEdit({ ...edit, button_url: e.target.value })} /></label></div>
              <div className="flex flex-wrap gap-2"><Button onClick={save} loading={saving} disabled={!edit.subject.trim() || !edit.body.trim()}>Save template</Button><Button variant="outline" onClick={() => { setEdit(null); setErr(null); }}>Cancel</Button></div>
              {connected && <div className="flex flex-wrap items-end gap-2 border-t border-champagne pt-3"><label className="text-sm"><span className="mb-1 block text-charcoal/70">Send a test to</span><Input type="email" className="w-60" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" /></label><Button variant="outline" onClick={sendTest} loading={testing} disabled={!testTo || !edit.subject.trim() || !edit.body.trim()}>Send test</Button></div>}
            </div>
            <EmailPreview subject={edit.subject} body={edit.body} buttonText={edit.button_text} buttonUrl={edit.button_url} storeName={storeName} promotional={edit.kind === 'promotional'} postalAddress={postal} />
          </div></Card>)}

      <Card className="p-0"><h2 className="p-4 pb-2 font-medium">Order emails</h2>
        <p className="px-4 pb-2 text-xs text-charcoal/60">Sent automatically when WooCommerce reports the change (needs the order webhooks from Website tracking). Each is off until you switch it on. They go to the person who placed the order and do not need marketing permission.</p>
        <ul className="divide-y divide-champagne/60">{TX_EVENTS.map((x) => { const t = byEvent.get(x.event); return (
          <li key={x.event} className="flex flex-wrap items-center justify-between gap-2 p-4"><div className="min-w-0"><p className="font-medium">{x.label}</p><p className="text-xs text-charcoal/60">{x.hint}{t ? '' : ' No template yet.'}</p></div>
            <div className="flex items-center gap-3 text-sm">{t && <label className="flex items-center gap-1.5"><input type="checkbox" checked={t.enabled} onChange={(e) => toggle(t, e.target.checked)} />{t.enabled ? 'On' : 'Off'}</label>}
              <Button variant="outline" className="h-9" onClick={() => (t ? open(t) : setEdit(blank('transactional', x.event)))}><Pencil size={14} />{t ? 'Edit' : 'Create'}</Button></div></li>); })}</ul></Card>

      <Card className="p-0"><div className="flex items-center justify-between p-4 pb-2"><h2 className="font-medium">Promotional templates</h2><Button variant="outline" className="h-9" onClick={() => setEdit(blank('promotional'))}>New template</Button></div>
        {promo.length === 0 ? <EmptyState icon={<Mail size={22} />} title="No promotional templates yet" action={<Button onClick={addStarters} loading={adding}>Add starter templates</Button>}>Welcome, abandoned cart, win-back, VIP, new product, product recommendation and birthday emails to start from.</EmptyState> : (
          <ul className="divide-y divide-champagne/60">{promo.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 p-4"><div className="min-w-0"><p className="font-medium">{t.name}</p><p className="truncate text-xs text-charcoal/60">{t.subject}</p></div>
              <div className="flex gap-2"><Button variant="outline" className="h-9" onClick={() => useIn(t)}>Use in a campaign</Button><Button variant="outline" className="h-9" onClick={() => open(t)} aria-label={`Edit ${t.name}`}><Pencil size={14} /></Button><Button variant="outline" className="h-9" onClick={() => remove(t)} aria-label={`Delete ${t.name}`}><Trash2 size={14} /></Button></div></li>))}</ul>)}
        <p className="p-4 pt-2 text-xs text-charcoal/60">Welcome, abandoned-cart and birthday emails are written here, but they are sent by hand as campaigns for now. Sending them automatically comes with automations (Phase 6).</p></Card>
    </div>
  );
}
