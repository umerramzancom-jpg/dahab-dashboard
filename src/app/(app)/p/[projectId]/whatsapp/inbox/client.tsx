'use client';
import Link from 'next/link';
import { MessageCircle } from 'lucide-react';
import type { WaMessage, WaThread } from '@/lib/whatsapp/load';
import { useProject } from '@/components/project-context';
import { WaConversation } from '@/components/wa-conversation';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/input';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function InboxClient({ projectId, threads, selected, messages, windowOpen, connected, needsMigration, error }: { projectId: string; threads: WaThread[]; selected: string | null; messages: WaMessage[]; windowOpen: boolean; connected: boolean; needsMigration: boolean; error: string | null }) {
  const { href } = useProject();
  const cur = threads.find((t) => t.phone === selected) ?? null;
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div><h1 className="font-serif text-3xl text-brown">WhatsApp conversations</h1>
        <p className="mt-1 text-sm text-charcoal/70">Messages sent to and received from customers. Customers' replies arrive through the webhook set up in <Link className="underline" href={href('/whatsapp/settings')}>WhatsApp settings</Link>.</p></div>
      {error && <Notice kind="error">{error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0016_whatsapp.sql</strong> in the Supabase SQL editor first, then reload this page.</Notice>}
      {threads.length === 0 ? <Card><EmptyState icon={<MessageCircle size={22} />} title="No conversations yet">Messages appear here after you send an order update or campaign, or when a customer writes to your WhatsApp number.</EmptyState></Card> : (
        <div className="grid gap-4 md:grid-cols-[18rem_1fr]">
          <Card className="max-h-[36rem] overflow-y-auto p-0"><ul>{threads.map((t) => (
            <li key={t.phone} className="border-b border-champagne/60 last:border-0"><Link href={href(`/whatsapp/inbox?p=${encodeURIComponent(t.phone)}`)} aria-current={t.phone === selected ? 'page' : undefined} className={`block p-3 text-sm hover:bg-champagne/30 ${t.phone === selected ? 'bg-champagne/50' : ''}`}>
              <div className="flex items-center justify-between gap-2"><span className="truncate font-medium">{t.name}</span><span className="shrink-0 text-[11px] text-charcoal/60">{when(t.last_at)}</span></div>
              <p className="truncate text-xs text-charcoal/70">{t.last_direction === 'out' ? 'You: ' : ''}{t.last_body || '(no text)'}</p>
              <p className="mt-0.5 text-[11px] text-charcoal/60">{t.opted_out ? 'Opted out' : t.window_open ? 'Can reply (24-hour window open)' : t.unread_hint ? 'Customer wrote last' : ''}</p></Link></li>))}</ul></Card>
          <Card className="space-y-3">{cur ? (<>
            <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="font-medium">{cur.name}</h2><span className="text-xs text-charcoal/60">{cur.phone}</span></div>
            {cur.customer_id && <Link className="text-xs underline" href={href(`/customers/${cur.customer_id}`)}>Open customer profile</Link>}
            <WaConversation projectId={projectId} customerId={cur.customer_id} messages={messages} windowOpen={windowOpen} optedOut={cur.opted_out} connected={connected} /></>) : <p className="text-sm text-charcoal/60">Choose a conversation.</p>}</Card>
        </div>)}
    </div>
  );
}
