'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { WaMessage } from '@/lib/whatsapp/load';
import { usePending } from '@/lib/use-pending';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/input';
import { Sparkles } from 'lucide-react';

const CHIPS: [string, string][] = [['status', 'Order status'], ['confirm', 'Confirm details'], ['address', 'Ask address'], ['delay', 'Sorry for delay'], ['thanks', 'Thank you'], ['price', 'Price / stock'], ['returns', 'Return / exchange']];
const TONE: [string, string][] = [['friendly', 'Friendly'], ['short', 'Short'], ['formal', 'Formal']];
interface Opt { label: string; text: string }

export const WA_STATUS: Record<string, string> = { queued: 'Waiting to send', sending: 'Sending', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed', skipped: 'Not sent', received: 'Received' };
export const WA_SKIP: Record<string, string> = { no_consent: 'no marketing permission', no_phone: 'no phone number', no_permission: 'no permission for order updates', consent_withdrawn: 'permission withdrawn', template_not_approved: 'template not approved', window_closed: '24-hour window closed', unknown_customer: 'unknown customer', campaign_cancelled: 'campaign cancelled' };
const KIND: Record<string, string> = { transactional: 'Order update', promotional: 'Campaign', service: 'Reply', inbound: '' };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Message history for one conversation, with a reply box that only appears while WhatsApp's 24-hour window is open. */
export function WaConversation({ projectId, customerId, messages, windowOpen, optedOut, connected }: { projectId: string; customerId: string | null; messages: WaMessage[]; windowOpen: boolean; optedOut: boolean; connected: boolean }) {
  const router = useRouter(), toast = useToast();
  const [text, setText] = useState(''), [err, setErr] = useState<string | null>(null);
  const [send, sending] = usePending(async () => {
    setErr(null);
    try {
      const r = await fetch('/api/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'reply', projectId, customerId, text }) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? 'The reply could not be sent');
      setText(''); toast.success('Reply sent.'); router.refresh();
    } catch (e) { setErr((e as Error).message); }
  });
  const phone = messages[0]?.phone ?? '';
  const [intent, setIntent] = useState('status'), [tone, setTone] = useState('friendly'), [note, setNote] = useState(''), [opts, setOpts] = useState<Opt[]>([]), [aiErr, setAiErr] = useState<string | null>(null);
  const ask = async (mode: 'suggest' | 'improve') => {
    setAiErr(null);
    const r = await fetch('/api/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'ai_reply', projectId, phone, mode, intent: mode === 'suggest' ? intent : '', instruction: mode === 'suggest' ? note : '', tone, draft: text }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? 'The AI could not write a reply');
    setOpts(j.replies ?? []);
  };
  const [suggest, suggesting] = usePending(async () => { try { await ask('suggest'); } catch (e) { setAiErr((e as Error).message); } });
  const [polish, polishing] = usePending(async () => { try { await ask('improve'); } catch (e) { setAiErr((e as Error).message); } });
  const canReply = connected && !!customerId && windowOpen && !optedOut;
  return (
    <div className="space-y-3">
      {messages.length === 0 ? <p className="text-sm text-charcoal/60">No WhatsApp messages yet.</p> : (
        <ol className="max-h-[28rem] space-y-2 overflow-y-auto rounded-lg border border-champagne bg-cream/50 p-3">
          {messages.map((m) => { const mine = m.direction === 'out'; return (
            <li key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${mine ? 'bg-champagne/70' : 'border border-champagne bg-white dark:bg-transparent'}`}>
                {mine && KIND[m.kind] && <p className="text-[11px] text-charcoal/60">{KIND[m.kind]}{m.provider === 'meta_cloud' ? ' · WhatsApp Cloud API' : ''}</p>}
                <p className="whitespace-pre-wrap break-words">{m.body || '(no text)'}</p>
                <p className="mt-1 text-[11px] text-charcoal/60">{when(m.occurred_at)}{mine ? ` · ${WA_STATUS[m.status] ?? m.status}${m.status === 'skipped' && m.skip_reason ? ` (${WA_SKIP[m.skip_reason] ?? m.skip_reason})` : ''}` : ''}</p>
                {m.status === 'failed' && <p role="alert" className="mt-1 text-xs text-red-800">{m.error ?? 'WhatsApp could not deliver this message.'}{m.error_code ? ` (code ${m.error_code})` : ''}</p>}
              </div>
            </li>); })}
        </ol>)}
      {optedOut && <Notice kind="error">This customer opted out of WhatsApp messages. Nothing will be sent to them.</Notice>}
      {err && <Notice kind="error">{err}</Notice>}
      {canReply ? (
        <div className="space-y-2">
          <div className="space-y-2 rounded-lg border border-champagne bg-cream/50 p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium"><Sparkles size={15} aria-hidden /> Reply with AI (Roman Urdu)</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="What should the reply do">{CHIPS.map(([k, l]) => <button key={k} type="button" aria-pressed={intent === k} onClick={() => setIntent(k)} className={`rounded-full border px-2.5 py-1 text-xs ${intent === k ? 'border-dusty bg-champagne/70' : 'border-champagne bg-white dark:bg-transparent'}`}>{l}</button>)}</div>
            <div className="flex flex-wrap items-center gap-2"><input aria-label="Anything else the reply should say" className="min-w-[10rem] flex-1 rounded-md border border-champagne bg-cream px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-dusty" maxLength={300} placeholder="Optional: what to say, in your own words" value={note} onChange={(e) => setNote(e.target.value)} />
              <select aria-label="Tone" className="rounded-md border border-champagne bg-cream px-2 py-1.5 text-sm" value={tone} onChange={(e) => setTone(e.target.value)}>{TONE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div className="flex flex-wrap gap-2"><Button variant="outline" onClick={suggest} loading={suggesting}>Suggest replies</Button>
              <Button variant="outline" onClick={polish} loading={polishing} disabled={!text.trim()}>Polish my text</Button></div>
            {aiErr && <Notice kind="error">{aiErr}</Notice>}
            {opts.length > 0 && <ul className="space-y-2">{opts.map((o, i) => (
              <li key={i} className="rounded-md border border-champagne bg-white p-2.5 text-sm dark:bg-transparent"><p className="text-[11px] text-charcoal/60">{o.label}</p><p className="whitespace-pre-wrap break-words">{o.text}</p>
                <button type="button" className="mt-1 text-xs underline" onClick={() => { setText(o.text); setOpts([]); }}>Use this reply</button></li>))}</ul>}
            <p className="text-[11px] text-charcoal/60">The AI only writes a draft from this chat and the customer's orders. You read and edit it, then press Send. Check order details before sending.</p>
          </div>
          <textarea className="w-full rounded-md border border-champagne bg-cream px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-dusty" rows={3} maxLength={4096} placeholder="Write a reply" value={text} onChange={(e) => setText(e.target.value)} />
          <Button onClick={send} loading={sending} disabled={!text.trim()}>Send reply</Button></div>
      ) : !optedOut && (
        <p className="text-xs text-charcoal/60">{!connected ? 'Connect WhatsApp to reply.' : !customerId ? 'This number is not linked to a customer, so replies are not available here.' : 'WhatsApp only allows free-text replies within 24 hours of the customer\'s last message. To contact them now, use an approved template in a campaign.'}</p>)}
    </div>
  );
}
