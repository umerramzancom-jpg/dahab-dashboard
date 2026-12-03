'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Mail } from 'lucide-react';
import type { CampaignRow, Stats } from '@/lib/email/load';
import { fmtPct } from '@/lib/money';
import { createClient } from '@/lib/supabase/client';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/input';
import { useState } from 'react';

export const STATUS_LABEL: Record<string, string> = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', cancelled: 'Cancelled', failed: 'Failed' };
const pct = (n: number, d: number) => (d > 0 ? fmtPct((n / d) * 100) : '–');

export function CampaignsClient({ userId, projectId, campaigns, connected, needsAttention, needsMigration, error }: { userId: string; projectId: string; campaigns: (CampaignRow & { stats: Stats | null })[]; connected: boolean; needsAttention: boolean; needsMigration: boolean; error: string | null }) {
  const router = useRouter(), { href } = useProject();
  const [err, setErr] = useState<string | null>(null);
  const [create, creating] = usePending(async () => {
    setErr(null);
    const { data, error: e } = await createClient().from('email_campaigns').insert({ user_id: userId, project_id: projectId, name: 'New campaign' }).select('id').single();
    if (e || !data) { setErr(e?.message ?? 'Could not create the campaign'); return; }
    router.push(href(`/email/campaigns/${data.id}`));
  });
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="font-serif text-3xl text-brown">Email campaigns</h1>
        <p className="mt-1 text-sm text-charcoal/70">Send promotional email to customers who agreed to receive it.</p></div>
        <div className="flex gap-2"><Link href={href('/email/templates')} className="inline-flex h-10 items-center rounded-md border border-champagne px-4 text-sm hover:bg-champagne/40">Templates</Link><Link href={href('/email/settings')} className="inline-flex h-10 items-center rounded-md border border-champagne px-4 text-sm hover:bg-champagne/40">Email settings</Link><Button onClick={create} loading={creating} disabled={needsMigration}>New campaign</Button></div></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0015_email.sql</strong> in the Supabase SQL editor first, then reload this page.</Notice>}
      {!connected && !needsMigration && <Notice kind="error">{needsAttention ? 'Your email provider needs attention.' : 'Email is not connected yet.'} <Link className="underline" href={href('/email/settings')}>Open Email settings</Link>. You can still write drafts.</Notice>}
      <Card className="overflow-x-auto p-0">
        {campaigns.length === 0 ? <EmptyState icon={<Mail size={22} />} title="No campaigns yet" action={<Button onClick={create} loading={creating} disabled={needsMigration}>Create your first campaign</Button>}>Pick a template, choose who should get it, send a test to yourself, then send or schedule it.</EmptyState> : (
          <table className="w-full min-w-[760px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-3">Campaign</th><th className="p-3">Status</th><th className="p-3 text-right">Recipients</th><th className="p-3 text-right">Delivered</th><th className="p-3 text-right">Opened</th><th className="p-3 text-right">Clicked</th><th className="p-3 text-right">Bounced</th></tr></thead>
            <tbody>{campaigns.map((c) => { const s = c.stats, sent = s?.sent ?? 0; return (
              <tr key={c.id} className="border-b border-champagne/60 last:border-0"><td className="p-3"><Link href={href(`/email/campaigns/${c.id}`)} className="font-medium text-brown hover:underline">{c.name}</Link><div className="text-xs text-charcoal/60">{c.subject || 'No subject yet'}</div></td>
                <td className="p-3">{STATUS_LABEL[c.status] ?? c.status}{c.status === 'scheduled' && c.scheduled_at ? <div className="text-xs text-charcoal/60">{new Date(c.scheduled_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div> : null}</td>
                <td className="p-3 text-right">{c.status === 'draft' || c.status === 'scheduled' ? '–' : c.total_recipients}</td>
                <td className="p-3 text-right">{s ? `${s.delivered} (${pct(s.delivered, sent)})` : '–'}</td><td className="p-3 text-right">{s ? `${s.opened} (${pct(s.opened, s.delivered || sent)})` : '–'}</td>
                <td className="p-3 text-right">{s ? `${s.clicked} (${pct(s.clicked, s.delivered || sent)})` : '–'}</td><td className="p-3 text-right">{s ? s.bounced : '–'}</td></tr>); })}</tbody></table>)}
      </Card>
    </div>
  );
}
