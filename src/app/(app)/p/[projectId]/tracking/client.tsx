'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Activity, Copy, KeyRound } from 'lucide-react';
import type { SiteStats, SiteView } from '@/lib/tracking/load';
import { createClient } from '@/lib/supabase/client';
import { usePending } from '@/lib/use-pending';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/input';

interface Props { projectId: string; site: SiteView | null; stats: SiteStats | null; needsMigration: boolean; error: string | null }
const sel = 'h-9 rounded-md border border-champagne bg-cream px-2 text-sm';
const when = (s: string | null) => (s ? new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Nothing yet');

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/tracking', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
function CopyBox({ label, value }: { label: string; value: string }) {
  const toast = useToast();
  return (
    <div><p className="mb-1 text-sm text-charcoal/70">{label}</p>
      <div className="flex items-stretch gap-2"><code className="min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-md border border-champagne bg-cream p-2 text-xs">{value}</code>
        <Button variant="outline" className="h-auto" aria-label={`Copy ${label}`} onClick={() => { navigator.clipboard.writeText(value).then(() => toast.success('Copied.'), () => toast.error('Copy failed. Select the text and copy it by hand.')); }}><Copy size={15} /></Button></div></div>
  );
}

export function TrackingClient({ projectId, site, stats, needsMigration, error }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [err, setErr] = useState<string | null>(null), [secret, setSecret] = useState<string | null>(null);
  const origin = typeof window === 'undefined' ? 'https://YOUR-ANDAZA-ADDRESS' : window.location.origin;
  const [setup, settingUp] = usePending(async () => { setErr(null); try { const r = await post<{ webhookSecret: string }>({ action: 'setup', projectId }); setSecret(r.webhookSecret); toast.success('Tracking is set up. Copy the webhook secret now: it is shown only once.'); router.refresh(); } catch (e) { setErr((e as Error).message); } });
  const [rotate, rotating] = usePending(async () => { setErr(null); try { const r = await post<{ webhookSecret: string }>({ action: 'rotate', projectId }); setSecret(r.webhookSecret); toast.success('New secret created. Update it in WooCommerce.'); } catch (e) { setErr((e as Error).message); } });
  const patch = async (p: Record<string, unknown>, done: string) => {
    setErr(null);
    const { error: e } = await createClient().from('tracking_sites').update(p).eq('project_id', projectId);
    if (e) { setErr(e.message); return; }
    toast.success(done); router.refresh();
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div><h1 className="font-serif text-3xl text-brown">Website tracking</h1>
        <p className="mt-1 text-sm text-charcoal/70">See how customers found your store and what they did before buying. Orders, payments and refunds always come from your store's signed webhooks; the script only adds visits, product views and cart activity.</p></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0014_tracking.sql</strong> in the Supabase SQL editor first, then reload this page.</Notice>}

      {!site && !needsMigration && (
        <Card><EmptyState icon={<Activity size={22} />} title="Tracking is not set up yet" action={<Button onClick={setup} loading={settingUp}>Set up tracking</Button>}>
          This creates a site key for the script and a secret for order webhooks. It needs your WooCommerce store to be connected under Integrations.</EmptyState></Card>)}

      {site && (<>
        <Card className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-medium">Status</h2>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={site.enabled} onChange={(e) => patch({ enabled: e.target.checked }, e.target.checked ? 'Tracking turned on.' : 'Tracking turned off. Events are refused until you turn it back on.')} />Tracking is on</label></div>
          <dl className="grid grid-cols-[12rem_1fr] gap-y-1.5 text-sm">
            <dt className="text-charcoal/60">Last website event</dt><dd>{when(stats?.lastBrowser ?? null)}</dd>
            <dt className="text-charcoal/60">Last order webhook</dt><dd>{when(stats?.lastWebhook ?? null)}</dd>
            <dt className="text-charcoal/60">Events, last 7 days</dt><dd>{stats?.events7d ?? 0} ({stats?.pageViews7d ?? 0} page views)</dd>
            <dt className="text-charcoal/60">Visitors linked to customers</dt><dd>{stats?.linkedVisitors ?? 0}</dd>
            <dt className="text-charcoal/60">Accepted websites</dt><dd>{site.allowed_hosts.join(', ')}</dd>
          </dl></Card>

        <Card className="space-y-3"><h2 className="font-medium">Step 1. Put the script on your store</h2>
          <p className="text-sm text-charcoal/70">In WordPress, add this to the header of every page (for example with a header-and-footer plugin such as WPCode). Use the address you log in to Andaza at.</p>
          <CopyBox label="Tracking script" value={`<script async src="${origin}/andaza.js" data-key="${site.public_key}" data-consent="${site.consent_mode === 'required' ? 'required' : 'not-required'}"></script>`} />
          <div className="flex flex-wrap items-center gap-2 text-sm"><label htmlFor="cm" className="text-charcoal/70">Visitor permission</label>
            <select id="cm" className={sel} value={site.consent_mode} onChange={(e) => patch({ consent_mode: e.target.value }, 'Saved. Copy the script again: it changes with this setting.')}>
              <option value="required">Wait for the visitor to accept (recommended)</option><option value="not_required">Track without asking</option></select></div>
          <p className="text-xs text-charcoal/60">With "wait", nothing is recorded until your cookie banner calls <code>Andaza.consent(true)</code> (or your site uses the WP Consent API and the visitor accepts statistics cookies). Visitors who send Do Not Track or Global Privacy Control are never tracked. Check your local privacy rules: you decide which setting is right for your visitors.</p></Card>

        <Card className="space-y-3"><h2 className="font-medium">Step 2. Add two order webhooks in WooCommerce</h2>
          <p className="text-sm text-charcoal/70">WooCommerce → Settings → Advanced → Webhooks → Add webhook. Create one with topic <strong>Order created</strong> and one with <strong>Order updated</strong>. Status: Active. API version: WP REST API v3 (or latest). Use the same delivery URL and secret for both.</p>
          <CopyBox label="Delivery URL" value={`${origin}/api/webhooks/woocommerce/${site.id}`} />
          {secret ? (<><CopyBox label="Secret (shown only once)" value={secret} /><p className="text-xs text-charcoal/60">Copy it now. If you lose it, create a new secret and update both webhooks.</p></>)
            : <div className="flex flex-wrap items-center gap-3 text-sm"><span className="text-charcoal/70">The secret is stored encrypted and cannot be shown again.</span><Button variant="outline" onClick={rotate} loading={rotating}><KeyRound size={15} />Create a new secret</Button></div>}
          <p className="text-xs text-charcoal/60">Every webhook is checked against this secret, so nobody else can send orders to your account. Repeated deliveries are ignored.</p></Card>

        <Card className="space-y-3"><h2 className="font-medium">Privacy and data</h2>
          <div className="flex flex-wrap items-center gap-2 text-sm"><label htmlFor="ret" className="text-charcoal/70">Keep website events for</label>
            <select id="ret" className={sel} value={site.retention_days} onChange={(e) => patch({ retention_days: Number(e.target.value) }, 'Retention saved. Older events are removed automatically.')}>
              {[30, 90, 180, 365, 730, 1095].map((d) => <option key={d} value={d}>{d < 365 ? `${d} days` : d === 365 ? '1 year' : `${d / 365} years`}</option>)}</select></div>
          <ul className="list-disc space-y-1 pl-5 text-xs text-charcoal/70">
            <li>The script sets one first-party cookie (<code>andaza_vid</code>, one year) holding a random visitor code. It never reads names, emails, phone numbers or form fields.</li>
            <li>Page addresses are stored without their query string. The order key in a thank-you page address is hashed and never stored.</li>
            <li>A visitor becomes a known customer only when a purchase from that same browser is verified against your signed order webhook. Visits from other devices are never merged in.</li>
            <li>Visitors who have not bought stay anonymous. Abandoned-cart lists include only people who already bought from you before.</li>
          </ul></Card>
      </>)}
    </div>
  );
}
