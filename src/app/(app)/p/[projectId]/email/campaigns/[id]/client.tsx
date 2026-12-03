'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { unknownVariables } from '@/lib/email/render';
import type { AudienceOption, CampaignRow, Stats, TemplateRow } from '@/lib/email/load';
import { fmtPct } from '@/lib/money';
import { createClient } from '@/lib/supabase/client';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { EmailPreview, VariableChips } from '@/components/email-preview';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';
import { useConfirm } from '@/components/confirm';

const STATUS: Record<string, string> = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', cancelled: 'Cancelled', failed: 'Failed' };
const REASON: Record<string, string> = { no_consent: 'have not agreed to marketing email', no_email: 'have no email address', suppressed: 'bounced earlier or complained', consent_withdrawn: 'withdrew consent before their email was sent', unknown_customer: 'not found', campaign_cancelled: 'cancelled before sending' };
const area = 'w-full rounded-md border border-champagne bg-cream px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-dusty';
const pct = (n: number, d: number) => (d > 0 ? fmtPct((n / d) * 100) : '–');
async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
const toLocalInput = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

interface Props { projectId: string; storeName: string; campaign: CampaignRow; stats: Stats | null; skipReasons: Record<string, number>; connected: boolean; postal: string | null; templates: TemplateRow[]; audiences: AudienceOption[] }
export function CampaignClient({ projectId, storeName, campaign: c, stats: initialStats, skipReasons, connected, postal, templates, audiences }: Props) {
  const ask = useConfirm();
  const router = useRouter(), toast = useToast(), { href } = useProject();
  const editable = c.status === 'draft' || c.status === 'scheduled';
  const [err, setErr] = useState<string | null>(null), [stats, setStats] = useState<Stats | null>(initialStats), [status, setStatus] = useState(c.status), [remaining, setRemaining] = useState<number | null>(null);
  const [f, setF] = useState({ name: c.name, template_id: c.template_id ?? '', subject: c.subject, body: c.body, button_text: c.button_text ?? '', button_url: c.button_url ?? '', featured_product: c.featured_product ?? '', audience: c.audience });
  const [when, setWhen] = useState(toLocalInput(c.scheduled_at)), [testTo, setTestTo] = useState('');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const aud = audiences.find((a) => a.key === f.audience) ?? audiences[0];
  const bad = unknownVariables(f.subject, f.body, f.button_text, f.button_url);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const pickTemplate = (id: string) => { const t = templates.find((x) => x.id === id); set(t ? { template_id: id, subject: t.subject, body: t.body, button_text: t.button_text ?? '', button_url: t.button_url ?? '' } : { template_id: '' }); };
  const insert = (v: string) => { const el = bodyRef.current; const s = el?.selectionStart ?? f.body.length, e = el?.selectionEnd ?? s; set({ body: f.body.slice(0, s) + v + f.body.slice(e) }); };
  const row = () => ({ name: f.name.trim() || 'Untitled campaign', template_id: f.template_id || null, subject: f.subject.trim(), body: f.body, button_text: f.button_text.trim() || null, button_url: f.button_url.trim() || null, featured_product: f.featured_product.trim() || null, audience: f.audience });
  const persist = async (extra: Record<string, unknown> = {}) => { const { error } = await createClient().from('email_campaigns').update({ ...row(), ...extra }).eq('id', c.id); if (error) throw new Error(error.message); };
  const guard = (fn: () => Promise<void>) => async () => { setErr(null); try { await fn(); } catch (e) { setErr((e as Error).message); } };

  const [saveDraft, saving] = usePending(guard(async () => { await persist({ status: 'draft', scheduled_at: null }); toast.success('Draft saved.'); router.refresh(); }));
  const [schedule, scheduling] = usePending(guard(async () => {
    if (!when) throw new Error('Choose a date and time.');
    const iso = new Date(when).toISOString(); if (new Date(iso).getTime() < Date.now() + 60_000) throw new Error('Choose a time in the future.');
    await persist({ status: 'scheduled', scheduled_at: iso });
    toast.success('Scheduled. It starts at the chosen time once Andaza\'s scheduled job runs (see the note below).'); router.refresh();
  }));
  const [test, testing] = usePending(guard(async () => { await post({ action: 'test', projectId, to: testTo, subject: f.subject, body: f.body, buttonText: f.button_text, buttonUrl: f.button_url, promotional: true }); toast.success('Test email sent. Check your inbox.'); }));
  const drive = async (first: boolean) => {
    // sends in rounds of up to ~40 seconds until nothing is left
    let r = await post<{ status: string; remaining: number; queued?: number; skipped?: number }>({ action: first ? 'start' : 'continue', campaignId: c.id }); setStatus(r.status); setRemaining(r.remaining);
    for (let i = 0; i < 120 && r.status === 'sending' && r.remaining > 0; i++) { r = await post({ action: 'continue', campaignId: c.id }); setStatus(r.status); setRemaining(r.remaining); }
    router.refresh();
    return r;
  };
  const [send, sending] = usePending(guard(async () => {
    if (!connected) throw new Error('Connect your email provider first (Email settings).');
    if (!aud || aud.eligible === 0) throw new Error('Nobody in this audience has agreed to marketing email, so there is nobody to send to.');
    if (!(await ask(`Send "${f.subject}" to ${aud.eligible} ${aud.eligible === 1 ? 'person' : 'people'} now? This cannot be undone.`))) return;
    await persist(); const r = await drive(true);
    toast.success(r.status === 'sent' ? 'Campaign sent.' : 'Sending started. You can leave this page; remaining emails go out in the background.');
  }));
  const [resume, resuming] = usePending(guard(async () => { await drive(false); }));
  const [cancel, cancelling] = usePending(guard(async () => { if (!(await ask('Cancel this campaign? Emails not sent yet will not be sent.'))) return; await post({ action: 'cancel', campaignId: c.id }); toast.success('Campaign cancelled.'); router.refresh(); }));
  useEffect(() => { setStatus(c.status); setStats(initialStats); }, [c.status, initialStats]);

  const sent = stats?.sent ?? 0;
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link href={href('/email')} className="inline-flex items-center gap-1 text-sm text-brown hover:underline"><ArrowLeft size={14} />All campaigns</Link>
      <div className="flex flex-wrap items-center justify-between gap-2"><h1 className="font-serif text-3xl text-brown">{c.name}</h1><span className="rounded-full bg-champagne/60 px-3 py-1 text-sm">{STATUS[status] ?? status}</span></div>
      {err && <Notice kind="error">{err}</Notice>}
      {!connected && editable && <Notice kind="error">Email is not connected. <Link className="underline" href={href('/email/settings')}>Open Email settings</Link> before sending.</Notice>}

      {!editable && (
        <Card className="space-y-3"><h2 className="font-medium">Results</h2>
          {status === 'sending' && <div className="flex flex-wrap items-center gap-3 rounded-md border border-champagne p-3 text-sm"><span>Still sending: {remaining ?? 'some'} left.</span><Button variant="outline" onClick={resume} loading={resuming}>Keep sending</Button><Button variant="outline" onClick={cancel} loading={cancelling}>Cancel the rest</Button></div>}
          {stats ? (<div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">{([['Recipients', c.total_recipients], ['Delivered', `${stats.delivered} · ${pct(stats.delivered, sent)}`], ['Opened', `${stats.opened} · ${pct(stats.opened, stats.delivered || sent)}`], ['Clicked', `${stats.clicked} · ${pct(stats.clicked, stats.delivered || sent)}`], ['Bounced', stats.bounced], ['Spam complaints', stats.complained]] as const).map(([k, v]) => (
            <div key={k} className="rounded-lg border border-champagne p-3"><p className="text-xs text-charcoal/60">{k}</p><p className="font-serif text-xl text-brown">{v}</p></div>))}</div>) : null}
          {stats && stats.failed > 0 && <p className="text-sm text-red-800">{stats.failed} email(s) could not be sent (see Email settings if your provider reports a problem).</p>}
          {Object.keys(skipReasons).length > 0 && <div className="text-sm text-charcoal/70"><p className="font-medium text-charcoal">Not sent to</p><ul className="list-disc pl-5">{Object.entries(skipReasons).map(([k, n]) => <li key={k}>{n} who {REASON[k] ?? k}</li>)}</ul></div>}
          <p className="text-xs text-charcoal/60">Delivered, opened and clicked come from your email provider through the Resend webhook (Email settings). Open counts are approximate. Sales from this campaign will be measured with attribution in a later phase.</p></Card>)}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3"><h2 className="font-medium">{editable ? 'Message' : 'What was sent'}</h2>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Campaign name (only you see this)</span><Input value={f.name} maxLength={120} disabled={!editable} onChange={(e) => set({ name: e.target.value })} /></label>
          {editable && templates.length > 0 && <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Start from a template</span><select className="h-10 w-full rounded-md border border-champagne bg-cream px-2" value={f.template_id} onChange={(e) => pickTemplate(e.target.value)}><option value="">Write from scratch</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Subject</span><Input value={f.subject} maxLength={200} disabled={!editable} onChange={(e) => set({ subject: e.target.value })} /></label>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Message</span><textarea ref={bodyRef} className={area} rows={9} maxLength={20000} disabled={!editable} value={f.body} onChange={(e) => set({ body: e.target.value })} /></label>
          {editable && <VariableChips onPick={insert} />}
          <div className="grid gap-3 sm:grid-cols-2"><label className="block text-sm"><span className="mb-1 block text-charcoal/70">Button text (optional)</span><Input value={f.button_text} maxLength={40} disabled={!editable} onChange={(e) => set({ button_text: e.target.value })} /></label>
            <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Button link</span><Input value={f.button_url} disabled={!editable} placeholder="https://… or {{cart_url}}" onChange={(e) => set({ button_url: e.target.value })} /></label></div>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Featured product (fills {'{{product_name}}'})</span><Input value={f.featured_product} maxLength={200} disabled={!editable} onChange={(e) => set({ featured_product: e.target.value })} /></label>
          {bad.length > 0 && <p role="alert" className="text-xs text-red-800">Not recognised: {bad.map((b) => `{{${b}}}`).join(', ')}. Check the spelling.</p>}
        </Card>
        <Card className="space-y-2"><h2 className="font-medium">Preview</h2><EmailPreview subject={f.subject} body={f.body} buttonText={f.button_text} buttonUrl={f.button_url} storeName={storeName} promotional postalAddress={postal} product={f.featured_product} />
          {!postal && editable && <p className="text-xs text-red-800">Add your postal address in Email settings: promotional emails must show it, and campaigns cannot be sent without it.</p>}</Card>
      </div>

      {editable && (<>
        <Card className="space-y-3"><h2 className="font-medium">Who gets it</h2>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Audience (a customer segment)</span><select className="h-10 w-full rounded-md border border-champagne bg-cream px-2" value={f.audience} onChange={(e) => set({ audience: e.target.value })}>{audiences.map((a) => <option key={a.key} value={a.key}>{a.name} ({a.members})</option>)}</select></label>
          {aud && <p className="text-sm"><strong>{aud.eligible}</strong> {aud.eligible === 1 ? 'person' : 'people'} will receive this. {aud.members - aud.eligible > 0 && <span className="text-charcoal/70">{aud.members - aud.eligible} more in this segment have not agreed to marketing email, or have no address, and will be skipped.</span>}</p>}
          <p className="text-xs text-charcoal/60">Only customers marked Subscribed are emailed. You can record consent on each customer's page, or bulk-manage it from Customers. Anyone who unsubscribes or bounces before their email goes out is skipped automatically.</p></Card>

        <Card className="space-y-3"><h2 className="font-medium">Send</h2>
          <div className="flex flex-wrap items-end gap-2"><label className="text-sm"><span className="mb-1 block text-charcoal/70">Send a test to</span><Input type="email" className="w-60" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" /></label><Button variant="outline" onClick={test} loading={testing} disabled={!connected || !testTo || !f.subject.trim() || !f.body.trim()}>Send test</Button></div>
          <div className="flex flex-wrap items-end gap-2 border-t border-champagne pt-3"><label className="text-sm"><span className="mb-1 block text-charcoal/70">Schedule for (your local time)</span><Input type="datetime-local" className="w-56" value={when} onChange={(e) => setWhen(e.target.value)} /></label><Button variant="outline" onClick={schedule} loading={scheduling} disabled={!connected || !f.subject.trim() || !f.body.trim()}>{status === 'scheduled' ? 'Change schedule' : 'Schedule'}</Button>{status === 'scheduled' && <Button variant="outline" onClick={saveDraft} loading={saving}>Back to draft</Button>}</div>
          <div className="flex flex-wrap gap-2 border-t border-champagne pt-3"><Button onClick={send} loading={sending} disabled={!connected || bad.length > 0 || !f.subject.trim() || !f.body.trim() || !postal}>Send now</Button><Button variant="outline" onClick={saveDraft} loading={saving}>Save draft</Button></div>
          <p className="text-xs text-charcoal/60">Scheduled campaigns start when Andaza's scheduled job runs. Vercel's free plan runs it once a day; for on-time sends, call <code>/api/cron/email</code> every 5 minutes from a free scheduler such as cron-job.org (see the deployment guide).</p></Card></>)}
    </div>
  );
}
