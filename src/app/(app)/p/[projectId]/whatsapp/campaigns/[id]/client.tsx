'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { PREVIEW_VARS, renderText, unknownVariables, VARIABLES } from '@/lib/email/render';
import { cleanParam, fillBody } from '@/lib/whatsapp/provider';
import type { WaAudienceOption, WaCampaignRow, WaStats, WaTemplateRow } from '@/lib/whatsapp/load';
import { fmtPct } from '@/lib/money';
import { createClient } from '@/lib/supabase/client';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { WA_SKIP } from '@/components/wa-conversation';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';
import { useConfirm } from '@/components/confirm';

const STATUS: Record<string, string> = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', cancelled: 'Cancelled', failed: 'Failed' };
const pct = (n: number, d: number) => (d > 0 ? fmtPct((n / d) * 100) : '–');
async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
const toLocalInput = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const usable = (t: WaTemplateRow) => t.status === 'APPROVED' && t.supported && t.category !== 'AUTHENTICATION';

interface Props { projectId: string; storeName: string; campaign: WaCampaignRow; stats: WaStats | null; skipReasons: Record<string, number>; connected: boolean; templates: WaTemplateRow[]; audiences: WaAudienceOption[] }
export function CampaignClient({ projectId, storeName, campaign: c, stats, skipReasons, connected, templates, audiences }: Props) {
  const ask = useConfirm();
  const router = useRouter(), toast = useToast(), { href } = useProject();
  const editable = c.status === 'draft' || c.status === 'scheduled';
  const [err, setErr] = useState<string | null>(null), [status, setStatus] = useState(c.status), [remaining, setRemaining] = useState<number | null>(null);
  const [f, setF] = useState({ name: c.name, template_id: c.template_id ?? '', params: c.params ?? [], audience: c.audience });
  const [when, setWhen] = useState(toLocalInput(c.scheduled_at));
  const tpl = templates.find((t) => t.id === f.template_id), aud = audiences.find((a) => a.key === f.audience) ?? audiences[0];
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const pickTemplate = (id: string) => { const t = templates.find((x) => x.id === id); set({ template_id: id, params: Array.from({ length: t?.param_count ?? 0 }, (_, i) => f.params[i] ?? '') }); };
  const bad = unknownVariables(...f.params), filled = !!tpl && f.params.length === tpl.param_count && f.params.every((p) => p.trim());
  const preview = tpl ? fillBody(tpl.body, f.params.map((p) => cleanParam(renderText(p, { ...PREVIEW_VARS, store_name: storeName })))) : '';
  const row = () => ({ name: f.name.trim() || 'Untitled campaign', template_id: f.template_id || null, params: tpl ? f.params.slice(0, tpl.param_count) : [], audience: f.audience });
  const persist = async (extra: Record<string, unknown> = {}) => { const { error } = await createClient().from('whatsapp_campaigns').update({ ...row(), ...extra }).eq('id', c.id); if (error) throw new Error(error.message); };
  const guard = (fn: () => Promise<void>) => async () => { setErr(null); try { await fn(); } catch (e) { setErr((e as Error).message); } };
  const [saveDraft, saving] = usePending(guard(async () => { await persist({ status: 'draft', scheduled_at: null }); toast.success('Draft saved.'); router.refresh(); }));
  const [schedule, scheduling] = usePending(guard(async () => {
    if (!when) throw new Error('Choose a date and time.');
    const iso = new Date(when).toISOString(); if (new Date(iso).getTime() < Date.now() + 60_000) throw new Error('Choose a time in the future.');
    await persist({ status: 'scheduled', scheduled_at: iso }); toast.success('Scheduled. It starts at the chosen time once Andaza\'s scheduled job runs (see the note below).'); router.refresh();
  }));
  const drive = async (first: boolean) => {
    let r = await post<{ status: string; remaining: number }>({ action: first ? 'start' : 'continue', campaignId: c.id }); setStatus(r.status); setRemaining(r.remaining);
    for (let i = 0; i < 120 && r.status === 'sending' && r.remaining > 0; i++) { r = await post({ action: 'continue', campaignId: c.id }); setStatus(r.status); setRemaining(r.remaining); }
    router.refresh(); return r;
  };
  const [send, sending] = usePending(guard(async () => {
    if (!connected) throw new Error('Connect WhatsApp first (WhatsApp settings).');
    if (!aud || aud.eligible === 0) throw new Error('Nobody in this audience has agreed to WhatsApp marketing, so there is nobody to send to.');
    if (!(await ask(`Send "${tpl?.name}" to ${aud.eligible} ${aud.eligible === 1 ? 'person' : 'people'} now? This cannot be undone.`))) return;
    await persist(); const r = await drive(true);
    toast.success(r.status === 'sent' ? 'Campaign sent.' : 'Sending started. You can leave this page; the rest goes out in the background.');
  }));
  const [resume, resuming] = usePending(guard(async () => { await drive(false); }));
  const [cancel, cancelling] = usePending(guard(async () => { if (!(await ask('Cancel this campaign? Messages not sent yet will not be sent.'))) return; await post({ action: 'cancel', campaignId: c.id }); toast.success('Campaign cancelled.'); router.refresh(); }));
  useEffect(() => { setStatus(c.status); }, [c.status]);
  const sent = stats?.sent ?? 0;
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link href={href('/whatsapp')} className="inline-flex items-center gap-1 text-sm text-brown hover:underline"><ArrowLeft size={14} />All WhatsApp campaigns</Link>
      <div className="flex flex-wrap items-center justify-between gap-2"><h1 className="font-serif text-3xl text-brown">{c.name}</h1><span className="rounded-full bg-champagne/60 px-3 py-1 text-sm">{STATUS[status] ?? status}</span></div>
      {err && <Notice kind="error">{err}</Notice>}
      {!connected && editable && <Notice kind="error">WhatsApp is not connected. <Link className="underline" href={href('/whatsapp/settings')}>Open WhatsApp settings</Link> before sending.</Notice>}

      {!editable && (
        <Card className="space-y-3"><h2 className="font-medium">Results</h2>
          {status === 'sending' && <div className="flex flex-wrap items-center gap-3 rounded-md border border-champagne p-3 text-sm"><span>Still sending: {remaining ?? 'some'} left.</span><Button variant="outline" onClick={resume} loading={resuming}>Keep sending</Button><Button variant="outline" onClick={cancel} loading={cancelling}>Cancel the rest</Button></div>}
          {stats && <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">{([['Recipients', c.total_recipients], ['Sent', stats.sent], ['Delivered', `${stats.delivered} · ${pct(stats.delivered, sent)}`], ['Read', `${stats.read} · ${pct(stats.read, stats.delivered || sent)}`], ['Failed', stats.failed]] as const).map(([k, v]) => (
            <div key={k} className="rounded-lg border border-champagne p-3"><p className="text-xs text-charcoal/60">{k}</p><p className="font-serif text-xl text-brown">{v}</p></div>))}</div>}
          {Object.keys(skipReasons).length > 0 && <div className="text-sm text-charcoal/70"><p className="font-medium text-charcoal">Not sent to</p><ul className="list-disc pl-5">{Object.entries(skipReasons).map(([k, n]) => <li key={k}>{n}: {WA_SKIP[k] ?? k}</li>)}</ul></div>}
          <p className="text-xs text-charcoal/60">Delivered and read come from WhatsApp through the webhook (WhatsApp settings). Read counts only include people with read receipts switched on. Sales from this campaign will be measured with attribution in a later phase.</p></Card>)}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3"><h2 className="font-medium">{editable ? 'Message' : 'What was sent'}</h2>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Campaign name (only you see this)</span><Input value={f.name} maxLength={120} disabled={!editable} onChange={(e) => set({ name: e.target.value })} /></label>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Approved template</span>
            <select className="h-10 w-full rounded-md border border-champagne bg-cream px-2" disabled={!editable} value={f.template_id} onChange={(e) => pickTemplate(e.target.value)}><option value="">Choose a template</option>{templates.filter((t) => usable(t) || t.id === f.template_id).map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language}){usable(t) ? '' : ' - not approved'}</option>)}</select></label>
          {editable && !templates.some(usable) && <p className="text-xs text-red-800">No approved templates yet. <Link className="underline" href={href('/whatsapp/templates')}>Sync templates</Link> after WhatsApp approves one.</p>}
          {tpl && tpl.param_count > 0 && <div className="space-y-2"><datalist id="wa-vars">{VARIABLES.map((v) => <option key={v.name} value={`{{${v.name}}}`} />)}</datalist>
            {Array.from({ length: tpl.param_count }, (_, i) => <label key={i} className="block text-sm"><span className="mb-1 block text-charcoal/70">Fills {`{{${i + 1}}}`}</span><Input list="wa-vars" value={f.params[i] ?? ''} maxLength={200} disabled={!editable} placeholder="{{customer_name}}" onChange={(e) => set({ params: Array.from({ length: tpl.param_count }, (_, k) => (k === i ? e.target.value : f.params[k] ?? '')) })} /></label>)}</div>}
          {bad.length > 0 && <p role="alert" className="text-xs text-red-800">Not recognised: {bad.map((b) => `{{${b}}}`).join(', ')}. Check the spelling.</p>}
        </Card>
        <Card className="space-y-2"><h2 className="font-medium">Preview</h2>
          {tpl ? <div className="rounded-lg bg-[#e7f6dd] p-3 text-sm text-charcoal dark:bg-champagne/20"><p className="whitespace-pre-wrap break-words">{preview}</p></div> : <p className="text-sm text-charcoal/60">Choose a template to see the message.</p>}
          <p className="text-xs text-charcoal/60">The wording comes from the template approved by WhatsApp and cannot be changed here. Only the variables are yours to fill. The preview uses sample customer details.</p></Card>
      </div>

      {editable && (<>
        <Card className="space-y-3"><h2 className="font-medium">Who gets it</h2>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Audience (a customer segment)</span><select className="h-10 w-full rounded-md border border-champagne bg-cream px-2" value={f.audience} onChange={(e) => set({ audience: e.target.value })}>{audiences.map((a) => <option key={a.key} value={a.key}>{a.name} ({a.members})</option>)}</select></label>
          {aud && <p className="text-sm"><strong>{aud.eligible}</strong> {aud.eligible === 1 ? 'person' : 'people'} will receive this. {aud.members - aud.eligible > 0 && <span className="text-charcoal/70">{aud.members - aud.eligible} more in this segment have not subscribed to WhatsApp marketing, or have no phone number, and will be skipped.</span>}</p>}
          <p className="text-xs text-charcoal/60">Only customers marked Subscribed to WhatsApp are messaged. Record consent on each customer's page. Anyone who replies STOP or blocks marketing before their message goes out is skipped automatically.</p></Card>
        <Card className="space-y-3"><h2 className="font-medium">Send</h2>
          <div className="flex flex-wrap items-end gap-2"><label className="text-sm"><span className="mb-1 block text-charcoal/70">Schedule for (your local time)</span><Input type="datetime-local" className="w-56" value={when} onChange={(e) => setWhen(e.target.value)} /></label><Button variant="outline" onClick={schedule} loading={scheduling} disabled={!connected || !filled}>{status === 'scheduled' ? 'Change schedule' : 'Schedule'}</Button>{status === 'scheduled' && <Button variant="outline" onClick={saveDraft} loading={saving}>Back to draft</Button>}</div>
          <div className="flex flex-wrap gap-2 border-t border-champagne pt-3"><Button onClick={send} loading={sending} disabled={!connected || !filled || bad.length > 0}>Send now</Button><Button variant="outline" onClick={saveDraft} loading={saving}>Save draft</Button></div>
          <p className="text-xs text-charcoal/60">To test a template first, use <Link className="underline" href={href('/whatsapp/templates')}>Send a test</Link> on the Templates page. Scheduled campaigns start when Andaza's scheduled job runs. Vercel's free plan runs it once a day; for on-time sends, call <code>/api/cron/email</code> every 5 minutes from a free scheduler (the same job handles email and WhatsApp).</p></Card></>)}
    </div>
  );
}
