'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Copy, Disc3, RotateCcw, Sparkles } from 'lucide-react';
import type { SpinSettings, SpinTemplate, SpinWin } from '@/lib/spin/load';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { fmtDate, guessParams, previewBody } from '@/lib/spin/preview';
import { Collapsible } from '@/components/ui/collapsible';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Notice } from '@/components/ui/input';
import { Answer } from '../ai-advisor/markdown';
import type { TemplateDraft } from '@/lib/spin/ai';

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/spin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
const SELECT = 'h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm';
const VARS = ['customer_name', 'prize', 'coupon_code', 'expires', 'shop_url', 'store_name'];
const STATUS: Record<string, { label: string; cls: string }> = {
  waiting: { label: 'Waiting', cls: 'bg-blue-100 text-blue-900' }, sent: { label: 'Reminded', cls: 'bg-amber-100 text-amber-900' }, recovered: { label: 'Ordered after reminder', cls: 'bg-green-100 text-green-900' },
  converted: { label: 'Ordered on their own', cls: 'bg-green-100 text-green-900' }, expired: { label: 'Expired', cls: 'bg-champagne text-charcoal' }, skipped: { label: 'Not sent', cls: 'bg-champagne text-charcoal' }, failed: { label: 'Failed', cls: 'bg-red-100 text-red-900' } };
const when = (s: string | null) => (s ? new Date(s).toLocaleString() : '–');
const KIND: Record<string, string> = { discount: 'Discount', shipping: 'Free shipping', gift: 'Free gift' };
const toLocal = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
interface Reset { win: SpinWin; code: string; changeExpiry: boolean; expires: string; send: boolean }

export function SpinClient({ projectId, settings, templates, wins, stats, needsMigration, detail, error, waReady }: { projectId: string; settings: SpinSettings; templates: SpinTemplate[]; wins: SpinWin[]; stats: Record<string, number>; needsMigration: boolean; detail: string | null; error: string | null; waReady: boolean }) {
  const router = useRouter(), toast = useToast(), { href } = useProject();
  const [err, setErr] = useState<string | null>(null);
  const [everyWin, setEveryWin] = useState(false);
  const winCount = new Map<string, number>(); for (const x of wins) winCount.set(x.phone, (winCount.get(x.phone) ?? 0) + 1);
  const seenPhones = new Set<string>(), shownWins = everyWin ? wins : wins.filter((x) => (seenPhones.has(x.phone) ? false : (seenPhones.add(x.phone), true)));      // newest first, so each person appears once with their latest win
  const repeats = wins.length - winCount.size;
  const [secret, setSecret] = useState<string | null>(null);
  const [f, setF] = useState<SpinSettings>({ ...settings });
  const set = <K extends keyof SpinSettings>(k: K, v: SpinSettings[K]) => setF((x) => ({ ...x, [k]: v }));
  const [url, setUrl] = useState('');
  useEffect(() => { setUrl(`${window.location.origin}/api/webhooks/spin/${projectId}`); }, [projectId]);
  const copy = async (text: string, what: string) => { try { await navigator.clipboard.writeText(text); toast.success(`${what} copied.`); } catch { toast.error('Copy did not work. Select the text and copy it.'); } };
  const pick = (key: 'template_id' | 'gift_template_id', pk: 'params' | 'gift_params', id: string) => {
    const t = templates.find((x) => x.id === id), guess = t ? guessParams(t.body, t.param_count) : [];
    setF((x) => ({ ...x, [key]: id || null, [pk]: guess }));
  };
  const [save, saving] = usePending(async () => { setErr(null); try { await post({ action: 'save', projectId, ...f }); toast.success('Saved.'); router.refresh(); } catch (e) { setErr((e as Error).message); } });
  const [make, making] = usePending(async () => { setErr(null); try { const r = await post<{ secret: string }>({ action: 'create_secret', projectId }); setSecret(r.secret); router.refresh(); } catch (e) { setErr((e as Error).message); } });
  const [act, acting] = usePending(async (action: string, id: string) => { setErr(null); try { await post({ action, id }); toast.success('Done.'); router.refresh(); } catch (e) { setErr((e as Error).message); } });

  const [rs, setRs] = useState<Reset | null>(null);
  const openReset = (w: SpinWin) => setRs({ win: w, code: w.coupon_code ?? '', changeExpiry: false, expires: toLocal(w.expires_at), send: w.status !== 'waiting' });
  useEffect(() => { if (!rs) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setRs(null); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [rs]);
  const [doReset, resetting] = usePending(async () => {
    if (!rs) return; setErr(null);
    try {
      const r = await post<{ status: string; detail: string | null }>({ action: 'reset', id: rs.win.id, coupon_code: rs.code.trim() === (rs.win.coupon_code ?? '') ? '' : rs.code, set_expires: rs.changeExpiry, expires_at: rs.changeExpiry && rs.expires ? new Date(rs.expires).toISOString() : null, send_now: rs.send });
      toast.success(r.status === 'sent' ? 'Reset. The reminder was queued.' : r.status === 'waiting' ? 'Reset. It will be sent at the next check.' : `Reset. ${r.detail ?? ''}`); setRs(null); router.refresh();
    } catch (e) { setErr((e as Error).message); setRs(null); }
  });
  const [insight, setInsight] = useState<string | null>(null), [days, setDays] = useState(30), [aiErr, setAiErr] = useState<string | null>(null);
  const [review, reviewing] = usePending(async () => { setAiErr(null); setInsight(null); try { const r = await post<{ text: string }>({ action: 'ai_insights', projectId, days }); setInsight(r.text); } catch (e) { setAiErr((e as Error).message); } });
  const [tf, setTf] = useState({ kind: 'discount', language: 'roman_urdu', tone: 'friendly' }), [draft, setDraft] = useState<TemplateDraft | null>(null), [draftErr, setDraftErr] = useState<string | null>(null);
  const [write, writing] = usePending(async () => { setDraftErr(null); setDraft(null); try { const r = await post<{ draft: TemplateDraft }>({ action: 'ai_template', projectId, ...tf }); setDraft(r.draft); } catch (e) { setDraftErr((e as Error).message); } });

  const block = (title: string, key: 'template_id' | 'gift_template_id', pk: 'params' | 'gift_params', optional: boolean) => {
    const t = templates.find((x) => x.id === f[key]);
    return (
      <div className="space-y-2">
        <label className="block text-sm"><span className="mb-1 block text-charcoal/70">{title}</span>
          <select aria-label={title} className={SELECT} value={f[key] ?? ''} onChange={(e) => pick(key, pk, e.target.value)}><option value="">{optional ? 'Use the reminder template above' : 'Choose an approved template'}</option>{templates.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.language}, {x.category.toLowerCase()})</option>)}</select></label>
        {t && <div className="rounded-md bg-champagne/30 p-2 text-xs text-charcoal/80"><div className="mb-1 text-[11px] text-charcoal/60">How the customer will see it (sample values)</div><p className="whitespace-pre-wrap">{previewBody(t.body, f[pk], { customer_name: 'Ayesha', prize: 'BUY 2 GET 1 FREE', coupon_code: 'DAHAB-AB12CD', expires: fmtDate(new Date(Date.now() + 24 * 3_600_000).toISOString(), 'Asia/Karachi'), shop_url: 'https://dahab.pk', store_name: 'DAHAB' })}</p></div>}
        {t && t.param_count > 0 && JSON.stringify(guessParams(t.body, t.param_count)) !== JSON.stringify(f[pk]) && <p className="text-xs text-charcoal/70">Check the preview above. <button type="button" className="underline" onClick={() => set(pk, guessParams(t.body, t.param_count))}>Use the suggested values</button> if a variable shows the wrong thing (for example a code where the end time should be).</p>}
        {t && t.param_count > 0 && <div className="grid gap-2 sm:grid-cols-2">{Array.from({ length: t.param_count }, (_, i) => <label key={i} className="block text-xs"><span className="mb-1 block text-charcoal/70">Fills {`{{${i + 1}}}`}</span><Input list="spin-vars" maxLength={200} value={f[pk][i] ?? ''} onChange={(e) => { const p = [...f[pk]]; p[i] = e.target.value; set(pk, p); }} /></label>)}</div>}
      </div>);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div><h1 className="font-serif text-3xl text-brown">Spin and win</h1>
        <p className="mt-1 max-w-2xl text-sm text-charcoal/70">When a visitor wins on your wheel and does not order, Andaza sends one WhatsApp reminder with their prize: the promo code, or the free gift offer. You choose how long to wait.</p></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0020_spin_wheel.sql</strong> in the Supabase SQL editor (after 0012 to 0019), then reload this page.{detail && <span className="mt-1 block text-xs">Database said: {detail}</span>}</Notice>}
      {!needsMigration && !waReady && <Notice kind="error">WhatsApp is not connected. <Link className="underline" href={href('/whatsapp/settings')}>Open WhatsApp settings</Link>.</Notice>}

      {!needsMigration && settings.secret_set && !settings.enabled && <Notice kind="error">Reminders are off. Wins are listed here, but nobody is messaged. Open Settings, choose your template and tick &ldquo;Remind winners who do not order&rdquo;.</Notice>}

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">{(['waiting', 'sent', 'recovered', 'converted', 'skipped', 'expired'] as const).map((k) => <div key={k} className="rounded-lg border border-champagne p-3 text-sm"><div className="text-xs text-charcoal/70">{STATUS[k].label}</div><div className="text-2xl font-medium">{stats[k] ?? 0}</div></div>)}</div>

      {repeats > 0 && <div className="mb-2 flex items-center justify-between text-xs text-charcoal/70"><span>{everyWin ? `Showing every win (${wins.length}).` : `Each person is shown once, with their latest win (${winCount.size} people, ${wins.length} wins).`}</span><button type="button" className="underline" onClick={() => setEveryWin(!everyWin)}>{everyWin ? 'Show each person once' : 'Show every win'}</button></div>}
      <Card className="overflow-x-auto p-0">
        {wins.length === 0 ? <EmptyState icon={<Disc3 size={22} />} title="No wheel wins yet">Once the plugin is connected, every prize a visitor wins appears here with what happened next.</EmptyState> : (
          <table className="w-full min-w-[820px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-3">Won</th><th className="p-3">Phone</th><th className="p-3">Prize</th><th className="p-3">Status</th><th className="p-3">Reminder</th><th className="p-3" /></tr></thead>
            <tbody>{shownWins.map((w) => (
              <tr key={w.id} className="border-b border-champagne/60 align-top last:border-0">
                <td className="p-3 text-charcoal/70">{when(w.won_at)}</td><td className="p-3">{w.phone}{!everyWin && (winCount.get(w.phone) ?? 1) > 1 && <div className="text-xs text-charcoal/60">{winCount.get(w.phone)} wins</div>}</td>
                <td className="p-3 font-medium">{w.prize_name}<div className="text-xs font-normal text-charcoal/60">{KIND[w.kind] ?? w.kind}{w.coupon_code ? ` · ${w.coupon_code}` : ''}{w.expires_at ? ` · ends ${new Date(w.expires_at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</div></td>
                <td className="p-3">{w.delivery?.status === 'failed' ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-800">Not delivered</span> : <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS[w.status]?.cls ?? ''}`}>{STATUS[w.status]?.label ?? w.status}</span>}{w.delivery?.status === 'failed' && w.delivery.error && <div className="mt-1 text-xs text-red-800">{w.delivery.error}</div>}{(w.delivery?.status === 'delivered' || w.delivery?.status === 'read') && <div className="mt-1 text-xs text-charcoal/70">{w.delivery.status === 'read' ? 'Read by the customer' : 'Delivered to the phone'}</div>}{w.delivery?.status === 'failed' ? null : w.detail && <div className="mt-1 text-xs text-charcoal/70">{w.detail}</div>}</td>
                <td className="p-3 text-xs text-charcoal/70">{w.status === 'waiting' ? `Due ${when(w.remind_at)}` : w.reminded_at ? `Sent ${when(w.reminded_at)}` : '–'}</td>
                <td className="p-3"><div className="flex flex-wrap justify-end gap-1">{w.status === 'waiting' && <><Button variant="outline" loading={acting} onClick={() => act('send_now', w.id)}>Remind now</Button><Button variant="outline" loading={acting} onClick={() => act('skip', w.id)}>Skip</Button><Button variant="outline" onClick={() => openReset(w)}>Edit code</Button></>}{w.status !== 'waiting' && w.status !== 'converted' && w.status !== 'recovered' && <Button variant="outline" onClick={() => openReset(w)}><RotateCcw size={14} className="mr-1" />Reset</Button>}</div></td></tr>))}</tbody></table>)}
      </Card>
      <Collapsible title="AI tools" summary="Review how your wheel is doing, or have the AI write your WhatsApp reminder template.">
        <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="flex items-center gap-2 font-medium"><Sparkles size={16} />Review my wheel</h2>
            <div className="flex items-center gap-2"><select aria-label="Period" className={`${SELECT} w-36`} value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option></select>
              <Button onClick={review} loading={reviewing} disabled={needsMigration}>Review</Button></div></div>
          <p className="text-xs text-charcoal/70">The AI explains your wheel&rsquo;s numbers: which prizes lead to orders, how well reminders work, and what to change. It only uses your own figures.</p>
          {aiErr && <Notice kind="error">{aiErr}</Notice>}
          {insight && <div className="rounded-md bg-champagne/30 p-3 text-sm"><Answer text={insight} /></div>}
        </Card>
        <Card className="space-y-3 p-4">
          <h2 className="flex items-center gap-2 font-medium"><Sparkles size={16} />Write my reminder template</h2>
          <p className="text-xs text-charcoal/70">Get a draft that follows WhatsApp&rsquo;s rules. You still create it in WhatsApp Manager and wait for approval (Andaza cannot approve it for you).</p>
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="block text-xs"><span className="mb-1 block text-charcoal/70">Prize type</span><select className={SELECT} value={tf.kind} onChange={(e) => setTf({ ...tf, kind: e.target.value })}><option value="discount">Discount with a code</option><option value="shipping">Free shipping</option><option value="gift">Buy 2 get 1 free</option></select></label>
            <label className="block text-xs"><span className="mb-1 block text-charcoal/70">Language</span><select className={SELECT} value={tf.language} onChange={(e) => setTf({ ...tf, language: e.target.value })}><option value="roman_urdu">Roman Urdu</option><option value="english">English</option></select></label>
            <label className="block text-xs"><span className="mb-1 block text-charcoal/70">Tone</span><select className={SELECT} value={tf.tone} onChange={(e) => setTf({ ...tf, tone: e.target.value })}><option value="friendly">Warm and friendly</option><option value="short">Short and direct</option><option value="polite">Polite</option></select></label></div>
          <Button onClick={write} loading={writing} disabled={needsMigration}>Write the template</Button>
          {draftErr && <Notice kind="error">{draftErr}</Notice>}
          {draft && (
            <div className="space-y-2 rounded-md border border-champagne p-3 text-sm">
              {([['Template name', draft.name], ['Header (optional)', draft.header], ['Body', draft.body], ['Footer (optional)', draft.footer]] as const).filter(([, v]) => v).map(([k, v]) => (
                <div key={k}><div className="mb-1 flex items-center justify-between text-xs text-charcoal/70"><span>{k}</span><button type="button" className="inline-flex items-center gap-1 underline" onClick={() => copy(v, k)}><Copy size={12} />Copy</button></div><p className="whitespace-pre-wrap rounded-md bg-champagne/30 p-2">{v}</p></div>))}
              <div className="text-xs text-charcoal/80"><div className="mb-1 font-medium">Variables and example values for Meta</div><ul className="space-y-0.5">{draft.variables.map((v, i) => <li key={i}>{`{{${i + 1}}}`} is the customer&rsquo;s <strong>{v.replace('_', ' ')}</strong>. Example to enter in Meta: <em>{draft.samples[i]}</em></li>)}</ul></div>
              <p className="text-xs text-charcoal/70">Steps: create a <strong>Marketing</strong> template in WhatsApp Manager with this text, wait for approval, press Sync templates in WA templates, then choose it in Settings below. Andaza fills each variable for you.</p>
            </div>)}
        </Card>
      </Collapsible>
      <Collapsible title="Settings" summary={settings.enabled && settings.secret_set && settings.template_id ? `Reminders are on. Sent ${settings.delay_minutes % 60 === 0 ? `${settings.delay_minutes / 60} hour${settings.delay_minutes === 60 ? '' : 's'}` : `${settings.delay_minutes} minutes`} after a win.` : 'Not set up yet. Open this to connect the plugin and choose your reminder.'} defaultOpen={!(settings.enabled && settings.secret_set && settings.template_id)}>
      <Card className="space-y-3 p-4">
        <h2 className="font-medium">1. Connect your wheel plugin</h2>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-charcoal/80"><li>Install the updated Dahab Spin &amp; Win plugin (version 1.4.0 or newer) on your WordPress site.</li><li>Create the secret below and copy it. It is shown only once.</li><li>In WordPress open DAHAB, Settings, Andaza. Paste the address and the secret, tick the box, save, then press &ldquo;Send a test message&rdquo;.</li></ol>
        <div><span className="mb-1 block text-xs text-charcoal/70">Address for the plugin</span>
          <div className="flex gap-2"><Input readOnly aria-label="Address for the plugin" value={url} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} /><Button variant="outline" onClick={() => copy(url, 'Address')} aria-label="Copy address"><Copy size={16} /></Button></div></div>
        {secret ? (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm"><p className="font-medium">Copy your secret now. You will not see it again.</p>
            <div className="mt-2 flex gap-2"><Input readOnly aria-label="Secret" value={secret} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} /><Button variant="outline" onClick={() => copy(secret, 'Secret')} aria-label="Copy secret"><Copy size={16} /></Button></div></div>
        ) : (
          <div className="flex flex-wrap items-center gap-2"><Button variant="outline" onClick={make} loading={making} disabled={needsMigration}>{settings.secret_set ? 'Replace the secret' : 'Create the secret'}</Button>
            <span className="text-xs text-charcoal/70">{settings.secret_set ? 'A secret exists. Replacing it stops the plugin until you paste the new one.' : 'No secret yet.'}</span></div>)}
      </Card>

      <Card className="space-y-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-medium">2. Reminder settings</h2>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.enabled} onChange={(e) => set('enabled', e.target.checked)} disabled={needsMigration} />Remind winners who do not order</label></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Remind after (minutes)</span><Input type="number" min={5} max={2880} className="w-32" value={f.delay_minutes} onChange={(e) => set('delay_minutes', Math.max(5, Math.min(2880, Math.round(Number(e.target.value) || 120))))} /><span className="mt-1 block text-xs text-charcoal/60">120 minutes is 2 hours.</span></label>
          <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Never remind after (hours)</span><Input type="number" min={1} max={720} className="w-32" value={f.max_age_hours} onChange={(e) => set('max_age_hours', Math.max(1, Math.min(720, Math.round(Number(e.target.value) || 72))))} /><span className="mt-1 block text-xs text-charcoal/60">Protects against a late reminder after downtime.</span></label></div>
        {templates.length === 0 && <p className="rounded-md bg-champagne/30 p-2 text-xs text-charcoal/80">No approved WhatsApp template yet. Create a Marketing template in WhatsApp Manager, for example <em>Aslamualukum {'{{1}}'}, your {'{{2}}'} is waiting. Use code {'{{3}}'} before {'{{4}}'}.</em> When Meta approves it, press Sync templates in <Link className="underline" href={href('/whatsapp/templates')}>WA templates</Link>.</p>}
        {block('Reminder for discount and shipping prizes', 'template_id', 'params', false)}
        {block('Reminder for "buy 2 get 1 free" prizes (optional)', 'gift_template_id', 'gift_params', true)}
        <datalist id="spin-vars">{VARS.map((v) => <option key={v} value={`{{${v}}}`} />)}</datalist>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.consent_attested} onChange={(e) => set('consent_attested', e.target.checked)} /><span>The wheel popup tells visitors that giving their WhatsApp number means they will get messages about their offer, including a reminder. <span className="text-charcoal/60">Without this, winners are listed but never messaged.</span></span></label>
        <Button onClick={save} loading={saving} disabled={needsMigration}>Save</Button>
      </Card>

      </Collapsible>
      {rs && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-charcoal/40 p-3 backdrop-blur-[1px] sm:items-center" onClick={() => setRs(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="reset-title" className="w-full max-w-md space-y-3 rounded-lg border border-champagne bg-cream p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <h2 id="reset-title" className="font-medium">{rs.win.status === 'waiting' ? 'Edit this win' : 'Reset this win'}</h2>
            <p className="text-sm text-charcoal/80">{rs.win.status === 'waiting' ? 'Change the code or expiry used in the reminder.' : 'The win goes back to waiting and the customer gets the reminder again. You can do this up to 3 times per win.'} Each reset records a new message, so make sure the customer still wants it.</p>
            <label className="block text-sm"><span className="mb-1 block text-charcoal/70">Code in the reminder</span><Input value={rs.code} maxLength={64} onChange={(e) => setRs({ ...rs, code: e.target.value })} autoFocus /><span className="mt-1 block text-xs text-charcoal/60">If you made a new coupon in your store, type it here. Leave it as it is to keep the same code.</span></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={rs.changeExpiry} onChange={(e) => setRs({ ...rs, changeExpiry: e.target.checked })} />Change the expiry</label>
            {rs.changeExpiry && <label className="block text-sm"><span className="mb-1 block text-charcoal/70">New expiry (leave empty for none)</span><Input type="datetime-local" value={rs.expires} onChange={(e) => setRs({ ...rs, expires: e.target.value })} /></label>}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={rs.send} onChange={(e) => setRs({ ...rs, send: e.target.checked })} />Send the reminder now</label>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><Button variant="outline" onClick={() => setRs(null)}>Go back</Button><Button onClick={doReset} loading={resetting}>{rs.win.status === 'waiting' ? 'Save' : 'Reset win'}</Button></div>
          </div>
        </div>)}
    </div>);
}
