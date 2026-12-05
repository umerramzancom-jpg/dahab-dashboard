'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';
import { VARIABLES } from '@/lib/email/render';
import { addDaysIso, COURIERS, DEFAULT_THANKS_NO, DEFAULT_THANKS_YES, DEFAULT_TRACKING, formatEta, renderMessage } from '@/lib/confirmation/messages';
import type { ConfRow, ConfSettings, ConfTemplate } from '@/lib/confirmation/load';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Collapsible } from '@/components/ui/collapsible';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Notice } from '@/components/ui/input';

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/confirmations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
const SELECT = 'h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm';
const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Waiting for reply', cls: 'bg-blue-100 text-blue-900' }, confirmed: { label: 'Confirmed', cls: 'bg-green-100 text-green-900' }, declined: { label: 'Not confirmed', cls: 'bg-red-100 text-red-900' },
  no_answer: { label: 'No answer', cls: 'bg-amber-100 text-amber-900' }, unreachable: { label: 'Not delivered', cls: 'bg-red-100 text-red-900' }, skipped: { label: 'Not sent', cls: 'bg-champagne text-charcoal' } };
const SYNC: Record<string, string> = { none: '', pending: 'Updating the store…', done: 'Set in your store', failed: 'Store not updated' };
const when = (s: string | null) => (s ? new Date(s).toLocaleString() : '–');

export function ConfirmationClient({ projectId, projectName, settings, templates, rows, needsMigration, detail, error, waReady, optin, counts }: { projectId: string; projectName: string; settings: ConfSettings; templates: ConfTemplate[]; rows: ConfRow[]; needsMigration: boolean; detail: string | null; error: string | null; waReady: boolean; optin: boolean; counts: Record<string, number> }) {
  const router = useRouter(), toast = useToast(), { href } = useProject();
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState<ConfSettings>({ ...settings });
  const set = <K extends keyof ConfSettings>(k: K, v: ConfSettings[K]) => setF((x) => ({ ...x, [k]: v }));
  const usable = templates.filter((t) => t.buttons.filter((b) => b.type === 'QUICK_REPLY').length >= 2);
  const t = templates.find((x) => x.id === f.template_id);
  const pick = (id: string) => { const n = templates.find((x) => x.id === id); setF((x) => ({ ...x, template_id: id || null, params: Array.from({ length: n?.param_count ?? 0 }, (_, i) => x.params[i] ?? (i === 0 ? '{{customer_name}}' : i === 1 ? '{{order_id}}' : i === 2 ? '{{order_total}}' : '')) })); };
  const run = (fn: () => Promise<void>) => async () => { setErr(null); try { await fn(); } catch (e) { setErr((e as Error).message); } };
  const [save, saving] = usePending(run(async () => { await post({ action: 'save', projectId, ...f }); toast.success('Saved.'); router.refresh(); }));
  const [testWrite, testing] = usePending(run(async () => { await post({ action: 'test_write', projectId }); toast.success('The store keys can change orders.'); }));
  const [act, acting] = usePending(async (action: string, id: string, answer?: string) => { setErr(null); try { await post({ action, id, answer }); toast.success('Done.'); router.refresh(); } catch (e) { setErr((e as Error).message); } });

  const today = new Date().toISOString().slice(0, 10);
  const [tr, setTr] = useState<ConfRow | null>(null), [courier, setCourier] = useState('TCS'), [otherCourier, setOtherCourier] = useState(''), [tid, setTid] = useState(''), [eta, setEta] = useState(addDaysIso(today, settings.tracking_days)), [override, setOverride] = useState<string | null>(null), [trErr, setTrErr] = useState<string | null>(null);
  const courierName = courier === 'Other' ? otherCourier.trim() || 'courier' : courier;
  const auto = useMemo(() => tr ? renderMessage(settings.tracking_text?.trim() || DEFAULT_TRACKING, { name: (tr.customer_name ?? '').split(' ')[0] || 'ji', order_id: tr.order_ref.replace(/^#/, ''), courier: courierName, tracking_id: tid.trim() || '…', delivery_date: formatEta(eta) ?? '…', store: projectName }) : '', [tr, courierName, tid, eta, settings.tracking_text, projectName]);
  const openTrack = (r: ConfRow) => { setTr(r); setTid(''); setOverride(null); setTrErr(null); setEta(addDaysIso(new Date().toISOString().slice(0, 10), settings.tracking_days)); };
  const [sendTrack, sendingTrack] = usePending(async () => {
    if (!tr) return; setTrErr(null);
    try { await post({ action: 'send_tracking', id: tr.id, courier: courierName, trackingId: tid, eta, text: override ?? auto }); toast.success('Tracking sent on WhatsApp.'); setTr(null); router.refresh(); } catch (e) { setTrErr((e as Error).message); }
  });
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div><h1 className="font-serif text-3xl text-brown">Order confirmation</h1>
        <p className="mt-1 max-w-2xl text-sm text-charcoal/70">For cash on delivery orders: Andaza asks the customer on WhatsApp to confirm, and the order follows their tap. Numbers that are not on WhatsApp and customers who do not reply are listed here so you can phone them.</p></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0019_order_confirmation.sql</strong> in the Supabase SQL editor (after 0012 to 0018), then reload this page. If you already ran it, run <code>notify pgrst, 'reload schema';</code> and reload.{detail && <span className="mt-1 block text-xs">Database said: {detail}</span>}</Notice>}
      {!needsMigration && !waReady && <Notice kind="error">WhatsApp is not connected. <Link className="underline" href={href('/whatsapp/settings')}>Open WhatsApp settings</Link>.</Notice>}
      {!needsMigration && waReady && !optin && <Notice kind="error">Confirm in <Link className="underline" href={href('/whatsapp/settings')}>WhatsApp settings</Link> that customers agreed to receive order updates on WhatsApp. Without it Andaza will not send order messages.</Notice>}

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">{Object.entries(STATUS).map(([k, v]) => <div key={k} className="rounded-lg border border-champagne p-3 text-sm"><div className="text-xs text-charcoal/70">{v.label}</div><div className="text-2xl font-medium">{counts[k] ?? 0}</div></div>)}</div>

      <Card className="overflow-x-auto p-0">
        {rows.length === 0 ? <EmptyState icon={<ShieldCheck size={22} />} title="No orders asked yet">Once this is switched on, each new cash on delivery order appears here with the customer's answer.</EmptyState> : (
          <table className="w-full min-w-[860px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-3">Order</th><th className="p-3">Customer</th><th className="p-3">Answer</th><th className="p-3">Asked</th><th className="p-3">Answered</th><th className="p-3">Store</th><th className="p-3" /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} className="border-b border-champagne/60 align-top last:border-0">
                <td className="p-3 font-medium">{r.order_ref || '–'}<div className="text-xs font-normal text-charcoal/60">{r.order_status}</div></td>
                <td className="p-3">{r.customer_name ?? '–'}<div className="text-xs text-charcoal/60">{r.phone}</div></td>
                <td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs ${STATUS[r.status]?.cls ?? ''}`}>{STATUS[r.status]?.label ?? r.status}</span>{r.answer_source === 'manual' && <span className="ml-1 text-xs text-charcoal/60">by you</span>}{r.detail && <div className="mt-1 text-xs text-charcoal/70">{r.detail}</div>}</td>
                <td className="p-3 text-charcoal/70">{when(r.asked_at)}{r.attempts > 1 && <div className="text-xs">asked {r.attempts} times</div>}</td><td className="p-3 text-charcoal/70">{when(r.answered_at)}</td>
                <td className="p-3 text-xs">{SYNC[r.wc_sync]}{r.wc_sync !== 'none' && r.wc_status && <span className="text-charcoal/60"> to {r.wc_status} when the customer answered</span>}{r.wc_error && <div className="text-red-800">{r.wc_error}</div>}</td>
                <td className="p-3"><div className="flex flex-wrap justify-end gap-1">
                  {['pending', 'no_answer', 'unreachable', 'skipped'].includes(r.status) && <><Button variant="outline" loading={acting} onClick={() => act('answer', r.id, 'yes')}>Confirm</Button><Button variant="outline" loading={acting} onClick={() => act('answer', r.id, 'no')}>Decline</Button></>}
                  {['no_answer', 'unreachable', 'skipped'].includes(r.status) && <Button variant="outline" loading={acting} onClick={() => act('ask_again', r.id)}>Ask again</Button>}
                  {r.status === 'confirmed' && (r.tracking_sent_at ? <span className="max-w-[12rem] text-right text-xs text-charcoal/70">Tracking sent: {r.tracking_courier} {r.tracking_number}{r.tracking_eta && <> · delivery {formatEta(r.tracking_eta)}</>}</span>
                    : r.window_until && Date.parse(r.window_until) > Date.now() ? <div className="text-right"><Button variant="outline" onClick={() => openTrack(r)}>Send tracking</Button><div className="mt-1 text-[11px] text-charcoal/60">Free until {new Date(r.window_until).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div></div>
                    : <span className="max-w-[12rem] text-right text-xs text-charcoal/60">24-hour window closed. Send tracking by SMS or call.</span>)}
                  {r.wc_sync === 'failed' && <Button variant="outline" loading={acting} onClick={() => act('retry_sync', r.id)}>Retry store update</Button>}</div></td></tr>))}</tbody></table>)}
      </Card>
      {tr && (
        <div role="dialog" aria-modal="true" aria-label="Send tracking" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onKeyDown={(e) => { if (e.key === 'Escape') setTr(null); }}>
          <Card className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto p-5">
            <h2 className="font-serif text-xl text-brown">Send tracking for order {tr.order_ref}</h2>
            <p className="text-xs text-charcoal/70">To {tr.customer_name ?? tr.phone}. This is a free message because the customer wrote to you in the last 24 hours.</p>
            {trErr && <Notice kind="error">{trErr}</Notice>}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Courier</span><select aria-label="Courier" className={SELECT} value={courier} onChange={(e) => setCourier(e.target.value)}>{COURIERS.map((c) => <option key={c}>{c}</option>)}</select></label>
              {courier === 'Other' ? <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Courier name</span><Input maxLength={60} value={otherCourier} onChange={(e) => setOtherCourier(e.target.value)} /></label> : <span />}
              <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Tracking ID</span><Input maxLength={40} value={tid} onChange={(e) => setTid(e.target.value)} autoFocus /></label>
              <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Estimated delivery</span><Input type="date" min={today} value={eta} onChange={(e) => setEta(e.target.value)} /></label></div>
            <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Message (you can edit it)</span><textarea aria-label="Message" rows={6} maxLength={1000} className="w-full rounded-md border border-champagne bg-cream px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-dusty" value={override ?? auto} onChange={(e) => setOverride(e.target.value)} /></label>
            {override !== null && <button type="button" className="text-xs underline" onClick={() => setOverride(null)}>Use the standard wording again</button>}
            <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setTr(null)}>Cancel</Button><Button onClick={sendTrack} loading={sendingTrack} disabled={!tid.trim() || !eta}>Send on WhatsApp</Button></div>
          </Card></div>)}
      <p className="text-xs text-charcoal/60">Only a tap on the buttons counts. Typed replies stay in <Link className="underline" href={href('/whatsapp/inbox')}>Conversations</Link> for you to read. A tap changes an order only while it is still open in your store: an order that already shipped keeps its status.</p>
      <Collapsible title="Settings" summary={settings.enabled && settings.template_id ? `On. Asks when the store order is ${settings.ask_statuses.join(', ')}.` : 'Not set up yet. Open this to choose your template and statuses.'} defaultOpen={!(settings.enabled && settings.template_id)}>
      <Card className="space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-medium">What to ask and when</h2>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.enabled} onChange={(e) => set('enabled', e.target.checked)} disabled={needsMigration} />Ask new orders to confirm</label></div>
        <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Template with two quick-reply buttons</span>
          <select aria-label="Template" className={SELECT} value={f.template_id ?? ''} onChange={(e) => pick(e.target.value)}><option value="">Choose an approved template</option>{usable.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.language})</option>)}</select></label>
        {usable.length === 0 && <p className="text-xs text-charcoal/70">No approved template has two quick-reply buttons yet. In WhatsApp Manager create a Utility template such as <em>Hi {'{{1}}'}, please confirm your order {'{{2}}'} ({'{{3}}'}).</em> with the buttons <strong>Confirm</strong> and <strong>Not confirmed</strong>. When Meta approves it, press Sync templates in <Link className="underline" href={href('/whatsapp/templates')}>WA templates</Link>.</p>}
        {t && (<>
          <p className="rounded-md bg-champagne/30 p-2 text-xs text-charcoal/80">{t.body}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Button that confirms</span><select aria-label="Confirm button" className={SELECT} value={f.confirm_button} onChange={(e) => set('confirm_button', Number(e.target.value))}>{t.buttons.map((b, i) => b.type === 'QUICK_REPLY' && <option key={i} value={i}>{b.text}</option>)}</select></label>
            <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Button that declines</span><select aria-label="Decline button" className={SELECT} value={f.decline_button} onChange={(e) => set('decline_button', Number(e.target.value))}>{t.buttons.map((b, i) => b.type === 'QUICK_REPLY' && <option key={i} value={i}>{b.text}</option>)}</select></label></div>
          {t.param_count > 0 && <div className="grid gap-2 sm:grid-cols-3">{Array.from({ length: t.param_count }, (_, i) => <label key={i} className="block text-xs"><span className="mb-1 block text-charcoal/70">Fills {`{{${i + 1}}}`}</span><Input list="conf-vars" maxLength={200} value={f.params[i] ?? ''} onChange={(e) => { const p = [...f.params]; p[i] = e.target.value; set('params', p); }} /></label>)}</div>}
        </>)}
        <datalist id="conf-vars">{VARIABLES.map((v) => <option key={v.name} value={`{{${v.name}}}`} />)}</datalist>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Ask when the store order is</span><Input value={f.ask_statuses.join(', ')} onChange={(e) => set('ask_statuses', e.target.value.split(',').map((x) => x.trim()).filter(Boolean))} /></label>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Confirmed order becomes</span><Input value={f.confirmed_wc_status} onChange={(e) => set('confirmed_wc_status', e.target.value)} /></label>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Declined order becomes</span><Input value={f.declined_wc_status} onChange={(e) => set('declined_wc_status', e.target.value)} /></label></div>
        <p className="text-xs text-charcoal/60">Use WooCommerce status names, separated by commas, for example <code>processing, on-hold</code>. Orders paid online are never asked.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Mark as “No answer” after (hours)</span><Input type="number" min={1} max={168} className="w-28" value={f.no_reply_hours} onChange={(e) => set('no_reply_hours', Math.max(1, Math.min(168, Math.round(Number(e.target.value) || 24))))} /></label>
          <div className="space-y-1 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.writeback} onChange={(e) => set('writeback', e.target.checked)} />Also change the order status in WooCommerce</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.thank_you} onChange={(e) => set('thank_you', e.target.checked)} />Send a short thank-you after the tap</label></div></div>
        <div className="space-y-3 border-t border-champagne pt-3">
          <h3 className="text-sm font-medium">Messages after the customer answers</h3>
          <p className="text-xs text-charcoal/70">Sent as free messages inside the 24-hour window the customer's tap opens. Leave a box empty to use the standard Roman Urdu wording. You can use {'{name}'}, {'{order_id}'}, {'{courier}'}, {'{tracking_id}'}, {'{delivery_date}'} and {'{store}'}.</p>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Thank-you after Confirm</span><textarea aria-label="Thank-you after Confirm" rows={2} maxLength={500} placeholder={DEFAULT_THANKS_YES} className="w-full rounded-md border border-champagne bg-cream px-3 py-2 text-sm" value={f.thanks_yes ?? ''} onChange={(e) => set('thanks_yes', e.target.value)} /></label>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Reply after Not confirmed</span><textarea aria-label="Reply after Not confirmed" rows={2} maxLength={500} placeholder={DEFAULT_THANKS_NO} className="w-full rounded-md border border-champagne bg-cream px-3 py-2 text-sm" value={f.thanks_no ?? ''} onChange={(e) => set('thanks_no', e.target.value)} /></label>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Tracking message (must include {'{tracking_id}'})</span><textarea aria-label="Tracking message" rows={4} maxLength={800} placeholder={DEFAULT_TRACKING} className="w-full rounded-md border border-champagne bg-cream px-3 py-2 text-sm" value={f.tracking_text ?? ''} onChange={(e) => set('tracking_text', e.target.value)} /></label>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Usual delivery time (days), used to pre-fill the estimated date</span><Input type="number" min={1} max={30} className="w-28" value={f.tracking_days} onChange={(e) => set('tracking_days', Math.max(1, Math.min(30, Math.round(Number(e.target.value) || 4))))} /></label></div>
        {f.writeback && <p className="text-xs text-charcoal/70">This needs a WooCommerce API key with <strong>Read/Write</strong> permission (WooCommerce, Settings, Advanced, REST API). Replace the key under <Link className="underline" href={href('/integrations')}>Integrations</Link> if yours is read-only, then press Test.</p>}
        <div className="flex flex-wrap gap-2"><Button onClick={save} loading={saving} disabled={needsMigration}>Save</Button><Button variant="outline" onClick={testWrite} loading={testing} disabled={needsMigration}>Test store write access</Button></div>
      </Card>

      </Collapsible>
    </div>);
}
