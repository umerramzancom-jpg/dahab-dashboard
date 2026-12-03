'use client';
import { useRef, useState } from 'react';
import { Sparkles, Send, RotateCcw } from 'lucide-react';
import { TASK_LABEL, type Task } from '@/lib/ai/prompts';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Notice } from '@/components/ui/input';
import { useProject } from '@/components/project-context';
import { Answer } from './markdown';

interface Msg { role: 'user' | 'assistant'; content: string; label?: string }
const EXAMPLES = ['Which product should I advertise first?', 'Why is my profit lower than last period?', 'How much should I spend per day on my best product?'];
const PERIODS: { v: 7 | 30 | 90; l: string }[] = [{ v: 7, l: 'Last 7 days' }, { v: 30, l: 'Last 30 days' }, { v: 90, l: 'Last 90 days' }];

export function AdvisorClient({ configured }: { configured: boolean }) {
  const { project } = useProject();
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  async function run(task: Task, label: string, question = '') {
    if (busy) return;
    setErr(null); setBusy(true);
    const history = msgs.filter((m) => !m.label).map(({ role, content }) => ({ role, content }));
    setMsgs((m) => [...m, { role: 'user', content: label, label: task === 'ask' ? undefined : label }]);
    try {
      const r = await fetch('/api/ai/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.id, task, days, question, history }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.');
      setMsgs((m) => [...m, { role: 'assistant', content: String(j.text) }]);
      setTimeout(() => end.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50);
    } catch (e) { setErr((e as Error).message); setMsgs((m) => m.slice(0, -1)); }
    finally { setBusy(false); }
  }
  const ask = () => { const t = q.trim(); if (t) { setQ(''); void run('ask', t, t); } };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div>
        <h1 className="flex items-center gap-2 font-display text-2xl text-charcoal"><Sparkles className="h-5 w-5 text-bronze" /> AI Advisor</h1>
        <p className="mt-1 text-sm text-charcoal/70">Plain-language advice on {project.name}, based only on the numbers Andaza has calculated. It explains and prioritises; it does not change any data.</p>
      </div>
      {!configured && <Notice kind="error">The AI Advisor is not switched on yet. The site owner needs to add the Replicate API key to the server settings (see the deployment guide).</Notice>}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium text-charcoal">Quick reviews</p>
          <div className="flex gap-1" role="group" aria-label="Period">
            {PERIODS.map((p) => <button key={p.v} type="button" onClick={() => setDays(p.v)} aria-pressed={days === p.v} className={`rounded-full border px-3 py-1 text-xs ${days === p.v ? 'border-bronze bg-bronze/10 text-charcoal' : 'border-champagne text-charcoal/70 hover:bg-champagne/30'}`}>{p.l}</button>)}
          </div>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {(Object.keys(TASK_LABEL) as Exclude<Task, 'ask'>[]).map((t) => (
            <button key={t} type="button" disabled={busy || !configured} onClick={() => run(t, TASK_LABEL[t].title)} className="rounded-lg border border-champagne p-3 text-left transition hover:bg-champagne/30 disabled:opacity-50">
              <span className="block text-sm font-medium text-charcoal">{TASK_LABEL[t].title}</span>
              <span className="block text-xs text-charcoal/60">{TASK_LABEL[t].hint}</span>
            </button>
          ))}
        </div>
      </Card>

      {msgs.length > 0 && (
        <div className="space-y-3" aria-live="polite">
          {msgs.map((m, i) => m.role === 'user'
            ? <div key={i} className="ml-auto w-fit max-w-[85%] rounded-2xl bg-champagne/50 px-4 py-2 text-sm text-charcoal">{m.content}</div>
            : <Card key={i}><Answer text={m.content} /></Card>)}
          {busy && <Card><p className="text-sm text-charcoal/60">Reading your numbers… this can take up to a minute.</p></Card>}
          <div ref={end} />
        </div>
      )}
      {err && <Notice kind="error">{err}</Notice>}

      <Card>
        <label htmlFor="ai-q" className="text-sm font-medium text-charcoal">Ask a question</label>
        <div className="mt-2 flex gap-2">
          <textarea id="ai-q" value={q} onChange={(e) => setQ(e.target.value)} maxLength={1000} rows={2} placeholder="e.g. Which campaign should I stop?" disabled={!configured}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }}
            className="min-h-[44px] flex-1 resize-none rounded-lg border border-champagne bg-cream px-3 py-2 text-sm text-charcoal outline-none focus:border-bronze" />
          <Button type="button" onClick={ask} disabled={busy || !q.trim() || !configured} aria-label="Send"><Send className="h-4 w-4" /></Button>
        </div>
        {msgs.length === 0 && <div className="mt-3 flex flex-wrap gap-2">{EXAMPLES.map((x) => <button key={x} type="button" disabled={!configured} onClick={() => setQ(x)} className="rounded-full border border-champagne px-3 py-1 text-xs text-charcoal/70 hover:bg-champagne/30 disabled:opacity-50">{x}</button>)}</div>}
        <div className="mt-3 flex items-center justify-between gap-3 text-xs text-charcoal/50">
          <span>Sent to the AI: totals, product and campaign names and your costs. Never customer names, phone numbers or addresses. Always double-check before spending money.</span>
          {msgs.length > 0 && <button type="button" onClick={() => { setMsgs([]); setErr(null); }} className="flex shrink-0 items-center gap-1 hover:text-charcoal"><RotateCcw className="h-3 w-3" /> New chat</button>}
        </div>
      </Card>
    </div>
  );
}
