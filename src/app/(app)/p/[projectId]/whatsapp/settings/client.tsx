'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Copy } from 'lucide-react';
import type { WaConnView } from '@/lib/whatsapp/load';
import { usePending } from '@/lib/use-pending';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, Notice } from '@/components/ui/input';
import { useConfirm } from '@/components/confirm';

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
const L = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => <label className="block text-sm"><span className="mb-1 block text-charcoal/70">{label}</span>{children}{hint && <span className="mt-1 block text-xs text-charcoal/60">{hint}</span>}</label>;
const STATUS: Record<string, string> = { connected: 'Connected', needs_attention: 'Needs attention', needs_setup: 'Not connected' };
const Copyable = ({ text, label }: { text: string; label: string }) => { const toast = useToast(); return (
  <div className="flex items-stretch gap-2"><code className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-md border border-champagne bg-cream p-2 text-xs">{text}</code>
    <Button variant="outline" className="h-auto" aria-label={label} onClick={() => navigator.clipboard.writeText(text).then(() => toast.success('Copied.'), () => toast.error('Copy failed.'))}><Copy size={15} /></Button></div>); };

export function SettingsClient({ projectId, conn, needsMigration, error }: { projectId: string; conn: WaConnView | null; needsMigration: boolean; error: string | null }) {
  const ask = useConfirm();
  const router = useRouter(), toast = useToast();
  const [err, setErr] = useState<string | null>(null), [verifyToken, setVerifyToken] = useState<string | null>(null);
  const [waba, setWaba] = useState(conn?.waba_id ?? ''), [phoneId, setPhoneId] = useState(conn?.phone_number_id ?? ''), [token, setToken] = useState(''), [secret, setSecret] = useState('');
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const run = async (fn: () => Promise<void>, ok: string) => { setErr(null); try { await fn(); toast.success(ok); router.refresh(); } catch (e) { setErr((e as Error).message); } };
  const [save, saving] = usePending(async () => { await run(async () => { const r = await post<{ verifyToken: string | null }>({ action: 'connect', projectId, wabaId: waba, phoneNumberId: phoneId, accessToken: token, appSecret: secret }); setToken(''); setSecret(''); if (r.verifyToken) setVerifyToken(r.verifyToken); }, 'WhatsApp settings saved and checked.'); });
  const [rotate, rotating] = usePending(async () => { await run(async () => { const r = await post<{ verifyToken: string }>({ action: 'verify_token', projectId }); setVerifyToken(r.verifyToken); }, 'New verify token created. Paste it into Meta.'); });
  const [optin, savingOptin] = usePending(async () => { await run(() => post({ action: 'tx_optin', projectId, value: !conn?.tx_optin_confirmed }), 'Saved.'); });
  const [disconnect, disconnecting] = usePending(async () => { if (!(await ask('Disconnect WhatsApp? Nothing will be sent until you connect again. Message history is kept.'))) return; await run(() => post({ action: 'disconnect', projectId }), 'WhatsApp disconnected.'); });
  const hook = conn ? `${origin}/api/webhooks/whatsapp/${conn.id}` : '';

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div><h1 className="font-serif text-3xl text-brown">WhatsApp settings</h1>
        <p className="mt-1 text-sm text-charcoal/70">Connect your own WhatsApp Business account through Meta's official WhatsApp Cloud API. Your access token and App Secret are encrypted on the server and can never be shown again. Andaza does not use WhatsApp Web or QR-code sessions.</p></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0016_whatsapp.sql</strong> in the Supabase SQL editor first, then reload this page.</Notice>}

      <Card className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-medium">Meta WhatsApp Cloud API</h2>
        {conn && <span className={`rounded-full px-2.5 py-0.5 text-xs ${conn.status === 'connected' ? 'bg-green-100 text-green-900' : 'bg-red-100 text-red-900'}`}>{STATUS[conn.status]}</span>}</div>
        {conn?.status === 'connected' && <p className="text-sm text-charcoal/70">{conn.verified_name ? `${conn.verified_name}, ` : ''}{conn.display_phone ?? ''}{conn.quality_rating ? ` · quality ${conn.quality_rating.toLowerCase()}` : ''}</p>}
        {conn?.status === 'needs_attention' && conn.status_detail && <Notice kind="error">{conn.status_detail}</Notice>}
        <ol className="list-decimal space-y-1 pl-5 text-xs text-charcoal/60">
          <li>In Meta Business Suite, create a WhatsApp Business Account and add your number (developers.facebook.com, then your app, then WhatsApp, API setup).</li>
          <li>Create a <strong>permanent</strong> access token: a System User in Business settings with <em>whatsapp_business_management</em> and <em>whatsapp_business_messaging</em>. The temporary token from the API setup page expires in 24 hours.</li>
          <li>Copy the <strong>WhatsApp Business Account ID</strong> and the <strong>Phone Number ID</strong> (API setup page), and your app's <strong>App Secret</strong> (App settings, Basic).</li>
        </ol>
        <div className="grid gap-3 sm:grid-cols-2">
          <L label="WhatsApp Business Account ID"><Input inputMode="numeric" value={waba} onChange={(e) => setWaba(e.target.value)} /></L>
          <L label="Phone Number ID" hint="The ID, not the phone number itself."><Input inputMode="numeric" value={phoneId} onChange={(e) => setPhoneId(e.target.value)} /></L>
          <L label="Permanent access token" hint={conn ? 'Saved. Leave empty to keep the current token.' : undefined}><Input type="password" autoComplete="off" placeholder={conn ? '••••••••••••' : 'EAA...'} value={token} onChange={(e) => setToken(e.target.value)} /></L>
          <L label="App Secret" hint={conn ? 'Saved. Leave empty to keep the current secret.' : 'Used only to check that webhook messages really come from WhatsApp.'}><Input type="password" autoComplete="off" placeholder={conn ? '••••••••••••' : ''} value={secret} onChange={(e) => setSecret(e.target.value)} /></L>
        </div>
        <div className="flex flex-wrap gap-2"><Button onClick={save} loading={saving} disabled={!waba || !phoneId || (!conn && (!token || !secret))}>Save and check</Button>{conn && <Button variant="outline" onClick={disconnect} loading={disconnecting}>Disconnect</Button>}</div>
        {conn?.last_checked_at && <p className="text-xs text-charcoal/60">Checked {new Date(conn.last_checked_at).toLocaleString('en-GB')}.</p>}
      </Card>

      {conn?.status === 'connected' && (<>
        <Card className="space-y-3"><h2 className="font-medium">Webhook (needed for delivery status and incoming messages)</h2>
          <p className="text-sm text-charcoal/70">In your Meta app, open <strong>WhatsApp, Configuration</strong>, press <em>Edit</em> next to Webhook, paste the URL and verify token below, then subscribe to the <strong>messages</strong> and <strong>message_template_status_update</strong> fields.</p>
          <L label="Callback URL"><Copyable text={hook} label="Copy callback URL" /></L>
          <L label="Verify token">{verifyToken ? <Copyable text={verifyToken} label="Copy verify token" /> : <p className="text-sm text-charcoal/60">Hidden. It is shown once when created.</p>}</L>
          <Button variant="outline" onClick={rotate} loading={rotating}>Create a new verify token</Button>
          <p className="text-xs text-charcoal/60">Without the webhook, messages are still sent, but Andaza will not learn whether they were delivered or read, customers' replies and STOP requests will not arrive, and template approvals will only update when you press Sync templates.</p></Card>

        <Card className="space-y-3"><h2 className="font-medium">Order updates</h2>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={conn.tx_optin_confirmed} disabled={savingOptin} onChange={optin} />
            <span>My checkout asks customers to agree to receive WhatsApp updates about their order.<span className="mt-1 block text-xs text-charcoal/60">WhatsApp requires opt-in before you message someone. When this is ticked, order updates also go to customers whose permission is "not asked". Customers who opted out never receive anything. This never makes anyone eligible for marketing campaigns.</span></span></label></Card>

        <Card className="space-y-2"><h2 className="font-medium">How WhatsApp rules are enforced</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm text-charcoal/70">
            <li>Messages that start a conversation must use a <strong>template approved by WhatsApp</strong>. Sync them on the Templates page.</li>
            <li><strong>Campaigns</strong> go only to customers marked <em>Subscribed</em> to WhatsApp. Permission is checked again when each message is sent.</li>
            <li>A customer who replies <em>STOP</em>, or blocks marketing in WhatsApp, is switched to Unsubscribed automatically.</li>
            <li>Free-text replies are possible only within 24 hours of the customer's last message.</li>
            <li>A message that fails after an unclear timeout is never repeated, so customers do not receive duplicates.</li>
          </ul></Card>
      </>)}
    </div>
  );
}
