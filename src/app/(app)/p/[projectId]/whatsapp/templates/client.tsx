'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { MessageCircle } from 'lucide-react';
import { TX_EVENTS } from '@/lib/email/transactional';
import { VARIABLES } from '@/lib/email/render';
import type { WaConnView, WaRuleRow, WaTemplateRow } from '@/lib/whatsapp/load';
import { usePending } from '@/lib/use-pending';
import { useProject } from '@/components/project-context';
import { useToast } from '@/components/toast';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Notice } from '@/components/ui/input';

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch('/api/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? 'The request failed');
  return j as T;
}
const BADGE: Record<string, string> = { APPROVED: 'bg-green-100 text-green-900', PENDING: 'bg-amber-100 text-amber-900', IN_APPEAL: 'bg-amber-100 text-amber-900' };
const STATUS_LABEL: Record<string, string> = { APPROVED: 'Approved', PENDING: 'In review', REJECTED: 'Rejected', PAUSED: 'Paused', DISABLED: 'Disabled', IN_APPEAL: 'In appeal' };
const usable = (t: WaTemplateRow) => t.status === 'APPROVED' && t.supported;

function RuleRow({ projectId, event, label, hint, templates, rule }: { projectId: string; event: string; label: string; hint: string; templates: WaTemplateRow[]; rule?: WaRuleRow }) {
  const router = useRouter(), toast = useToast();
  const [tid, setTid] = useState(rule?.template_id ?? ''), [params, setParams] = useState<string[]>(rule?.params ?? []), [on, setOn] = useState(rule?.enabled ?? false), [err, setErr] = useState<string | null>(null);
  const t = templates.find((x) => x.id === tid);
  const pick = (id: string) => { const n = templates.find((x) => x.id === id); setTid(id); setParams(Array.from({ length: n?.param_count ?? 0 }, (_, i) => (id === rule?.template_id ? rule.params[i] : params[i]) ?? '')); };
  const [save, saving] = usePending(async () => { setErr(null); try { await post({ action: 'save_rule', projectId, event, templateId: tid, params, enabled: on }); toast.success(`${label} saved.`); router.refresh(); } catch (e) { setErr((e as Error).message); } });
  const [remove, removing] = usePending(async () => { setErr(null); try { await post({ action: 'delete_rule', projectId, event }); setTid(''); setParams([]); setOn(false); router.refresh(); } catch (e) { setErr((e as Error).message); } });
  return (
    <div className="space-y-2 rounded-lg border border-champagne p-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-medium">{label}</p><p className="text-xs text-charcoal/60">{hint}</p></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={on} disabled={!tid} onChange={(e) => setOn(e.target.checked)} />Send</label></div>
      <select aria-label={`${label} template`} className="h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm" value={tid} onChange={(e) => pick(e.target.value)}>
        <option value="">Choose an approved template</option>{templates.filter((x) => usable(x) || x.id === tid).map((x) => <option key={x.id} value={x.id}>{x.name} ({x.language}){usable(x) ? '' : ' - not approved'}</option>)}</select>
      {t && <p className="rounded-md bg-champagne/30 p-2 text-xs text-charcoal/80">{t.body}</p>}
      {t && t.param_count > 0 && <div className="grid gap-2 sm:grid-cols-2">{Array.from({ length: t.param_count }, (_, i) => (
        <label key={i} className="block text-xs"><span className="mb-1 block text-charcoal/70">Fills {`{{${i + 1}}}`}</span><Input list="wa-vars" value={params[i] ?? ''} maxLength={200} placeholder="{{customer_name}}" onChange={(e) => setParams((p) => { const n = [...p]; n[i] = e.target.value; return n; })} /></label>))}</div>}
      {err && <p role="alert" className="text-xs text-red-800">{err}</p>}
      <div className="flex gap-2"><Button variant="outline" onClick={save} loading={saving} disabled={!tid}>Save</Button>{rule && <Button variant="outline" onClick={remove} loading={removing}>Remove</Button>}</div>
    </div>);
}

export function TemplatesClient({ projectId, conn, templates, rules, needsMigration, error }: { projectId: string; conn: WaConnView | null; templates: WaTemplateRow[]; rules: WaRuleRow[]; needsMigration: boolean; error: string | null }) {
  const router = useRouter(), toast = useToast(), { href } = useProject();
  const [err, setErr] = useState<string | null>(null), [testTpl, setTestTpl] = useState(''), [testTo, setTestTo] = useState(''), [testParams, setTestParams] = useState<string[]>([]);
  const connected = conn?.status === 'connected';
  const [sync, syncing] = usePending(async () => { setErr(null); try { const r = await post<{ synced: number; approved: number }>({ action: 'sync', projectId }); toast.success(`${r.synced} templates synced, ${r.approved} approved.`); router.refresh(); } catch (e) { setErr((e as Error).message); } });
  const tt = templates.find((x) => x.id === testTpl);
  const [test, testing] = usePending(async () => { setErr(null); try { await post({ action: 'test', projectId, to: testTo, templateId: testTpl, params: testParams }); toast.success('Test message sent. Check WhatsApp on that phone.'); } catch (e) { setErr((e as Error).message); } });
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="font-serif text-3xl text-brown">WhatsApp templates</h1>
        <p className="mt-1 max-w-2xl text-sm text-charcoal/70">Templates are written and approved in Meta (WhatsApp Manager). Andaza copies them, with their approval status, and sends only approved ones.</p></div>
        <div className="flex gap-2"><Link href={href('/whatsapp')} className="inline-flex h-10 items-center rounded-md border border-champagne px-4 text-sm hover:bg-champagne/40">Campaigns</Link><Button onClick={sync} loading={syncing} disabled={!connected || needsMigration}>Sync templates</Button></div></div>
      {(err || error) && <Notice kind="error">{err ?? error}</Notice>}
      {needsMigration && <Notice kind="error">Run migration <strong>0016_whatsapp.sql</strong> in the Supabase SQL editor first, then reload this page.</Notice>}
      {!connected && !needsMigration && <Notice kind="error">WhatsApp is not connected. <Link className="underline" href={href('/whatsapp/settings')}>Open WhatsApp settings</Link>.</Notice>}
      <datalist id="wa-vars">{VARIABLES.map((v) => <option key={v.name} value={`{{${v.name}}}`} />)}</datalist>

      <Card className="overflow-x-auto p-0">
        {templates.length === 0 ? <EmptyState icon={<MessageCircle size={22} />} title="No templates yet" action={connected ? <Button onClick={sync} loading={syncing}>Sync templates</Button> : undefined}>Create templates in WhatsApp Manager, wait for approval, then press Sync templates to bring them here.</EmptyState> : (
          <table className="w-full min-w-[720px] text-sm"><thead className="border-b border-champagne text-left text-xs text-brown"><tr><th className="p-3">Template</th><th className="p-3">Category</th><th className="p-3">Status</th><th className="p-3 text-right">Variables</th><th className="p-3">Message</th></tr></thead>
            <tbody>{templates.map((t) => (
              <tr key={t.id} className="border-b border-champagne/60 align-top last:border-0"><td className="p-3 font-medium">{t.name}<div className="text-xs font-normal text-charcoal/60">{t.language}</div></td><td className="p-3">{t.category.toLowerCase()}</td>
                <td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs ${BADGE[t.status] ?? 'bg-red-100 text-red-900'}`}>{STATUS_LABEL[t.status] ?? t.status.toLowerCase()}</span>{t.rejected_reason && t.rejected_reason !== 'NONE' && <div className="mt-1 text-xs text-red-800">{t.rejected_reason.toLowerCase().replace(/_/g, ' ')}</div>}{!t.supported && <div className="mt-1 text-xs text-charcoal/60">Cannot be sent from Andaza: {t.unsupported_reason}</div>}</td>
                <td className="p-3 text-right">{t.param_count}</td><td className="max-w-md p-3 text-xs text-charcoal/80"><span className="whitespace-pre-wrap">{t.body}</span></td></tr>))}</tbody></table>)}
      </Card>
      {conn?.templates_synced_at && <p className="text-xs text-charcoal/60">Last synced {new Date(conn.templates_synced_at).toLocaleString('en-GB')}. Approval changes also arrive automatically if the webhook is set up.</p>}

      <Card className="space-y-3"><h2 className="font-medium">Order notifications</h2>
        <p className="text-sm text-charcoal/70">Pick which approved template is sent for each order event. Messages go out when your store reports the change (through the Phase 3 WooCommerce order webhooks), only for changes in the last 48 hours, once per event, and only to customers WhatsApp may be used for (see WhatsApp settings).</p>
        <div className="grid gap-3 lg:grid-cols-2">{TX_EVENTS.map((e) => <RuleRow key={e.event + (rules.find((r) => r.event === e.event)?.template_id ?? '')} projectId={projectId} event={e.event} label={e.label} hint={e.hint} templates={templates} rule={rules.find((r) => r.event === e.event)} />)}</div>
        <p className="text-xs text-charcoal/60">Variables such as {'{{customer_name}}'}, {'{{order_id}}'} and {'{{order_total}}'} fill the template's numbered placeholders. Abandoned-cart reminders are sent automatically only after Phase 6 (automations); until then use a campaign to the Abandoned cart segment.</p></Card>

      {connected && templates.some(usable) && (
        <Card className="space-y-3"><h2 className="font-medium">Send a test</h2>
          <p className="text-xs text-charcoal/60">Sends a real message to a number you choose. While your WhatsApp account is in test mode, Meta only delivers to numbers added as recipients in the API setup page.</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-sm"><span className="mb-1 block text-charcoal/70">Template</span><select className="h-10 rounded-md border border-champagne bg-cream px-2" value={testTpl} onChange={(e) => { setTestTpl(e.target.value); const n = templates.find((x) => x.id === e.target.value); setTestParams(Array.from({ length: n?.param_count ?? 0 }, () => '')); }}><option value="">Choose</option>{templates.filter(usable).map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}</select></label>
            <label className="text-sm"><span className="mb-1 block text-charcoal/70">Your WhatsApp number</span><Input className="w-56" placeholder="+923001234567" value={testTo} onChange={(e) => setTestTo(e.target.value)} /></label></div>
          {tt && tt.param_count > 0 && <div className="grid gap-2 sm:grid-cols-3">{Array.from({ length: tt.param_count }, (_, i) => <label key={i} className="block text-xs"><span className="mb-1 block text-charcoal/70">{`{{${i + 1}}}`}</span><Input list="wa-vars" value={testParams[i] ?? ''} onChange={(e) => setTestParams((p) => { const n = [...p]; n[i] = e.target.value; return n; })} /></label>)}</div>}
          <Button variant="outline" onClick={test} loading={testing} disabled={!testTpl || !testTo || testParams.some((p) => !p.trim())}>Send test</Button></Card>)}
    </div>
  );
}
