'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Copy } from 'lucide-react';
import type { ConnView } from '@/lib/email/load';
import { usePending } from '@/lib/use-pending';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';
import { useConfirm } from '@/components/confirm';

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/email', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
const L = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => <label className="block text-sm"><span className="mb-1 block text-charcoal/70">{label}</span>{children}{hint && <span className="mt-1 block text-xs text-charcoal/60">{hint}</span>}</label>;
const STATUS: Record<string, string> = { connected: 'Connected', needs_attention: 'Needs attention', needs_setup: 'Not connected' };

export function SettingsClient({ projectId, projectName, conn, suppressed, needsMigration, error }: { projectId: string; projectName: string; conn: ConnView | null; suppressed: number; needsMigration: boolean; error: string | null }) {
  const ask = useConfirm();
  const router = useRouter(), toast = useToast();
  const [err, setErr] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState(''), [fromEmail, setFromEmail] = useState(conn?.from_email ?? ''), [fromName, setFromName] = useState(conn?.from_name ?? projectName), [replyTo, setReplyTo] = useState(conn?.reply_to ?? ''), [postal, setPostal] = useState(conn?.postal_address ?? '');
  const [secret, setSecret] = useState(''), [testTo, setTestTo] = useState('');
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const run = async (fn: () => Promise<unknown>, ok: string) => { setErr(null); try { await fn(); toast.success(ok); router.refresh(); } catch (e) { setErr((e as Error).message); } };
  const [save, saving] = usePending(async () => { await run(async () => { await post({ action: 'connect', projectId, apiKey, fromEmail, fromName, replyTo, postalAddress: postal }); setApiKey(''); }, 'Email settings saved and checked.'); });
  const [saveSecret, savingSecret] = usePending(async () => { await run(async () => { await post({ action: 'webhook_secret', projectId, secret }); setSecret(''); }, 'Signing secret saved.'); });
  const [test, testing] = usePending(async () => { await run(() => post({ action: 'test', projectId, to: testTo, subject: 'Test email from {{store_name}}', body: 'Hello {{customer_name}},\n\nIf you can read this, your email setup works.', promotional: false }), 'Test email sent. Check the inbox (and spam).'); });
  const [disconnect, disconnecting] = usePending(async () => { if (!(await ask('Disconnect email? Nothing will be sent until you connect again.'))) return; await run(() => post({ action: 'disconnect', projectId }), 'Email disconnected.'); });
  const hook = conn ? `${origin}/api/webhooks/resend/${conn.id}` : '';

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div><h1 className="font-serif text-3xl text-brown">Email settings</h1>
        <p className="mt-1 text-sm text-charcoal/70">Connect your own Resend account. Emails are sent from your domain and your reputation, using your API key. The key is encrypted on the server and can never be shown again.</p></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0015_email.sql</strong> in the Supabase SQL editor first, then reload this page.</Notice>}

      <Card className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-medium">Resend connection</h2>
        {conn && <span className={`rounded-full px-2.5 py-0.5 text-xs ${conn.status === 'connected' ? 'bg-green-100 text-green-900' : 'bg-red-100 text-red-900'}`}>{STATUS[conn.status]}</span>}</div>
        {conn?.status_detail && <p className="text-sm text-charcoal/70">{conn.status_detail}</p>}
        <p className="text-xs text-charcoal/60">Create an API key at resend.com/api-keys (a key with "Full access" lets Andaza check your domain; "Sending access" works too). Add and verify your sending domain at resend.com/domains first.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <L label="Resend API key" hint={conn ? 'Saved. Leave empty to keep the current key.' : undefined}><Input type="password" autoComplete="off" placeholder={conn ? '••••••••••••' : 're_...'} value={apiKey} onChange={(e) => setApiKey(e.target.value)} /></L>
          <L label="Send from (email)"><Input type="email" placeholder="hello@yourstore.com" value={fromEmail} onChange={(e) => setFromEmail(e.target.value)} /></L>
          <L label="Sender name"><Input value={fromName} maxLength={80} onChange={(e) => setFromName(e.target.value)} /></L>
          <L label="Reply-to (optional)"><Input type="email" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} /></L>
        </div>
        <L label="Business postal address" hint="Printed at the bottom of every promotional email. Marketing email laws, such as CAN-SPAM, require a real postal address. Promotional campaigns cannot be sent without it."><Input value={postal} maxLength={300} placeholder="Shop 4, Mall Road, Lahore, Pakistan" onChange={(e) => setPostal(e.target.value)} /></L>
        <div className="flex flex-wrap gap-2"><Button onClick={save} loading={saving} disabled={!fromEmail || (!conn && !apiKey)}>Save and check</Button>{conn && <Button variant="outline" onClick={disconnect} loading={disconnecting}>Disconnect</Button>}</div>
        {conn?.domain_status && <p className="text-xs text-charcoal/60">Domain status in Resend: <strong>{conn.domain_status.replace('_', ' ')}</strong>{conn.last_checked_at ? `, checked ${new Date(conn.last_checked_at).toLocaleString('en-GB')}` : ''}.</p>}
      </Card>

      {conn?.status === 'connected' && (<>
        <Card className="space-y-3"><h2 className="font-medium">Send a test email</h2>
          <div className="flex flex-wrap items-end gap-2"><L label="Send to"><Input type="email" className="w-72" placeholder="you@example.com" value={testTo} onChange={(e) => setTestTo(e.target.value)} /></L><Button variant="outline" onClick={test} loading={testing} disabled={!testTo}>Send test</Button></div></Card>

        <Card className="space-y-3"><h2 className="font-medium">Delivery tracking (recommended)</h2>
          <p className="text-sm text-charcoal/70">So Andaza learns when emails are delivered, opened, clicked, bounced or marked as spam: in Resend, open <strong>Webhooks</strong>, add a webhook with this URL, tick <em>delivered, bounced, complained, opened, clicked, failed</em>, then paste its signing secret below.</p>
          <div className="flex items-stretch gap-2"><code className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-md border border-champagne bg-cream p-2 text-xs">{hook}</code>
            <Button variant="outline" className="h-auto" aria-label="Copy webhook URL" onClick={() => navigator.clipboard.writeText(hook).then(() => toast.success('Copied.'), () => toast.error('Copy failed.'))}><Copy size={15} /></Button></div>
          <div className="flex flex-wrap items-end gap-2"><L label="Signing secret"><Input type="password" autoComplete="off" className="w-80" placeholder="whsec_..." value={secret} onChange={(e) => setSecret(e.target.value)} /></L><Button variant="outline" onClick={saveSecret} loading={savingSecret} disabled={!secret}>Save secret</Button></div>
          <p className="text-xs text-charcoal/60">Opens and clicks only appear if open and click tracking are switched on for your domain in Resend. Open counts are approximate: mail apps can pre-load images. A permanent bounce or a spam complaint stops all email to that address, and a complaint also withdraws marketing permission.</p>
          <p className="text-sm">Addresses currently blocked: <strong>{suppressed}</strong></p></Card>

        <Card className="space-y-2"><h2 className="font-medium">How consent works</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm text-charcoal/70">
            <li><strong>Promotional email</strong> (campaigns) goes only to customers marked <em>Subscribed</em> to email. Not asked and Unsubscribed are never emailed. Consent is checked again at the moment each message is sent, so withdrawing it stops the next email immediately.</li>
            <li><strong>Order emails</strong> (received, processing, completed, cancelled, refund, shipping) are separate. They go to the person who placed the order and never count as marketing permission.</li>
            <li>Every promotional email has an unsubscribe link and a one-click unsubscribe header. Unsubscribing stops marketing only.</li>
          </ul></Card>
      </>)}
    </div>
  );
}
