'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, Save, Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { CREATIVES, STATUSES, TARGETING } from '@/lib/enums';
import { fmt, num } from '@/lib/money';
import type { Ad, AdSet, Campaign } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';
import { Result } from '@/components/toast';
import { useConfirm } from '@/components/confirm';

interface Props { userId: string; currency: string; campaigns: Campaign[]; adSets: AdSet[]; ads: Ad[]; initialCampaignId: string; error: string | null }
const sel = 'h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm';
const isUrl = (v: string) => v === '' || /^https?:\/\/\S+$/.test(v);

export function PlannerClient({ userId, currency, campaigns, adSets, ads, initialCampaignId, error }: Props) {
  const ask = useConfirm();
  const router = useRouter();
  const { href } = useProject();
  const [cid, setCid] = useState(campaigns.some((c) => c.id === initialCampaignId) ? initialCampaignId : campaigns[0]?.id ?? '');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [gen, setGen] = useState({ sets: '5', ads: '3', budget: '', start: '', url: '' });
  const [busy, setBusy] = useState(false);

  const campaign = campaigns.find((c) => c.id === cid);
  const sets = adSets.filter((s) => s.campaign_id === cid);
  const setIds = new Set(sets.map((s) => s.id));
  const campAds = ads.filter((a) => setIds.has(a.ad_set_id));
  const urls = new Set(campAds.map((a) => (a.destination_url ?? '').trim()).filter(Boolean));
  const dailyTotal = sets.filter((s) => s.status !== 'paused' && s.status !== 'completed').reduce((t, s) => t + (s.daily_budget ?? 0), 0);

  const generate = async () => {
    const n = num(gen.sets), m = num(gen.ads), b = gen.budget.trim() === '' ? null : num(gen.budget);
    if (!Number.isInteger(n) || n! < 1 || n! > 30 || !Number.isInteger(m) || m! < 1 || m! > 20) return setMsg({ kind: 'error', text: 'Ad sets must be 1–30 and ads per ad set 1–20 (whole numbers).' });
    if (b !== null && b < 0) return setMsg({ kind: 'error', text: 'Budget must be 0 or more.' });
    if (!isUrl(gen.url.trim())) return setMsg({ kind: 'error', text: 'Landing page URL must start with http:// or https://' });
    if (sets.length > 0 && !(await ask(`This campaign already has ${sets.length} ad sets. Add ${n} more?`))) return;
    setBusy(true); setMsg(null);
    const supabase = createClient();
    const start = sets.length;
    const { data, error } = await supabase.from('ad_sets').insert(Array.from({ length: n! }, (_, i) => ({
      user_id: userId, campaign_id: cid, name: `Ad Set ${start + i + 1}`, daily_budget: b, start_date: gen.start || null, status: 'draft',
    }))).select('id,name');
    if (error || !data) { setBusy(false); return setMsg({ kind: 'error', text: error?.message ?? 'Could not create ad sets.' }); }
    const { error: e2 } = await supabase.from('ads').insert(data.flatMap((s, i) => Array.from({ length: m! }, (_, j) => ({
      user_id: userId, ad_set_id: s.id, name: `Ad ${start + i + 1}.${j + 1}`, destination_url: gen.url.trim() || null, status: 'draft',
    }))));
    setBusy(false);
    if (e2) return setMsg({ kind: 'error', text: `Ad sets were created but ads failed: ${e2.message}` });
    setMsg({ kind: 'ok', text: `Created ${n} ad sets with ${m} ads each (${n! * m!} ads).` }); router.refresh();
  };
  const addAdSet = async () => {
    const { error } = await createClient().from('ad_sets').insert({ user_id: userId, campaign_id: cid, name: `Ad Set ${sets.length + 1}`, status: 'draft' });
    if (error) return setMsg({ kind: 'error', text: error.message });
    router.refresh();
  };

  if (campaigns.length === 0) return <Card><p className="text-sm">Create a campaign first on the <Link className="underline" href={href('/campaigns')}>Campaigns</Link> page.</p></Card>;
  return (
    <div className="space-y-4">
      <h1 className="font-serif text-2xl text-brown">AB Testing Planner</h1>
      {error && <Notice kind="error">{error}</Notice>}
      <select aria-label="Campaign" className="h-10 rounded-md border border-champagne bg-cream px-3 text-sm" value={cid} onChange={(e) => setCid(e.target.value)}>
        {campaigns.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.budget_type})</option>)}
      </select>
      {campaign && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Ad sets" value={String(sets.length)} /><Metric label="Total ads" value={String(campAds.length)} />
            <Metric label="Daily budget (active/draft ad sets)" value={fmt(dailyTotal, currency)} help={campaign.budget_type === 'CBO' ? 'CBO campaign: Meta allocates one campaign budget, so ad set budgets here are for reference.' : 'Sum of ad set daily budgets, excluding paused and completed.'} />
            <Metric label="Campaign type" value={campaign.budget_type} />
          </div>
          {urls.size > 1 && <Notice kind="error">Ads in this campaign use {urls.size} different destination URLs. For a controlled audience test, keep the landing page, offer and price the same and change only the audience (or only the creative).</Notice>}
          <Card className="space-y-3">
            <h2 className="font-medium">Generate structure</h2>
            <p className="text-xs text-charcoal/60">Default test layout is 1 ABO campaign, 5 ad sets, 3 ads each (15 ads). Change any number. You can edit everything afterwards.</p>
            <div className="grid gap-2 sm:grid-cols-5">
              <Field label="Ad sets"><Input inputMode="numeric" value={gen.sets} onChange={(e) => setGen({ ...gen, sets: e.target.value })} /></Field>
              <Field label="Ads per ad set"><Input inputMode="numeric" value={gen.ads} onChange={(e) => setGen({ ...gen, ads: e.target.value })} /></Field>
              <Field label={`Daily budget per ad set (${currency})`}><Input inputMode="decimal" value={gen.budget} onChange={(e) => setGen({ ...gen, budget: e.target.value })} /></Field>
              <Field label="Start date"><Input type="date" value={gen.start} onChange={(e) => setGen({ ...gen, start: e.target.value })} /></Field>
              <Field label="Shared landing page URL"><Input value={gen.url} onChange={(e) => setGen({ ...gen, url: e.target.value })} /></Field>
            </div>
            <Button onClick={generate} loading={busy}>{busy ? 'Creating…' : 'Generate structure'}</Button>
          </Card>
          <Result msg={msg} />
          {sets.map((s) => <AdSetCard key={s.id} s={s} ads={ads.filter((a) => a.ad_set_id === s.id)} userId={userId} onChange={() => router.refresh()} />)}
          <Button variant="outline" onClick={addAdSet}><Plus size={16} />Add ad set</Button>
          <p className="text-xs text-charcoal/60">To compare creatives within the same audience, keep them in one ad set: they share the targeting and differ only by creative. Enter results on <Link className="underline" href={href('/ad-performance')}>Ad Performance</Link>; see winners on the campaign&apos;s results page.</p>
        </>
      )}
    </div>
  );
}

function AdSetCard({ s, ads, userId, onChange }: { s: AdSet; ads: Ad[]; userId: string; onChange: () => void }) {
  const ask = useConfirm();
  const [f, setF] = useState({ name: s.name, hyp: s.audience_hypothesis ?? '', type: s.targeting_type ?? '', desc: s.audience_description ?? '', budget: s.daily_budget === null ? '' : String(s.daily_budget), start: s.start_date ?? '', end: s.end_date ?? '', status: s.status });
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    setSaved(false);
    const b = f.budget.trim() === '' ? null : num(f.budget);
    if (!f.name.trim()) return setErr('Ad set name is required.');
    if (f.budget.trim() !== '' && (b === null || b < 0)) return setErr('Budget must be a number of 0 or more.');
    if (f.start && f.end && f.end < f.start) return setErr('End date is before start date.');
    const { error } = await createClient().from('ad_sets').update({ name: f.name.trim(), audience_hypothesis: f.hyp || null, targeting_type: f.type || null, audience_description: f.desc || null, daily_budget: b, start_date: f.start || null, end_date: f.end || null, status: f.status }).eq('id', s.id);
    if (error) return setErr(error.message);
    setErr(null); setSaved(true); onChange();
  };
  const del = async () => {
    if (!(await ask(`Delete "${s.name}", its ads and their performance rows?`))) return;
    const { error } = await createClient().from('ad_sets').delete().eq('id', s.id);
    if (error) return setErr(error.message);
    onChange();
  };
  const addAd = async () => {
    const { error } = await createClient().from('ads').insert({ user_id: userId, ad_set_id: s.id, name: `Ad ${ads.length + 1}`, destination_url: ads[0]?.destination_url ?? null, status: 'draft' });
    if (error) return setErr(error.message);
    onChange();
  };
  return (
    <Card className="space-y-3">
      <div className="grid gap-2 md:grid-cols-4">
        <Field label="Ad set name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Targeting type"><select className={sel} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="">Not set</option>{TARGETING.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Daily budget"><Input inputMode="decimal" value={f.budget} onChange={(e) => setF({ ...f, budget: e.target.value })} /></Field>
        <Field label="Status"><select className={sel} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{STATUSES.map((x) => <option key={x}>{x}</option>)}</select></Field>
        <Field label="Audience hypothesis"><Input placeholder="Why should this audience buy?" value={f.hyp} onChange={(e) => setF({ ...f, hyp: e.target.value })} /></Field>
        <Field label="Audience description"><Input value={f.desc} onChange={(e) => setF({ ...f, desc: e.target.value })} /></Field>
        <Field label="Start date"><Input type="date" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
        <Field label="End date"><Input type="date" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={save}><Save size={16} />Save ad set</Button>
        <Button variant="outline" onClick={addAd}><Plus size={16} />Add ad</Button>
        <Button variant="ghost" onClick={del} aria-label={`Delete ${s.name}`}><Trash2 size={16} />Delete ad set</Button>
        {saved && <span role="status" className="text-sm text-green-800">Saved</span>}
      </div>
      {err && <Notice kind="error">{err}</Notice>}
      <div className="grid gap-3 lg:grid-cols-3">{ads.map((a) => <AdBox key={a.id} a={a} onChange={onChange} />)}</div>
    </Card>
  );
}

function AdBox({ a, onChange }: { a: Ad; onChange: () => void }) {
  const ask = useConfirm();
  const [f, setF] = useState({ name: a.name, type: a.creative_type ?? '', angle: a.creative_angle ?? '', text: a.primary_text ?? '', head: a.headline ?? '', url: a.destination_url ?? '', status: a.status });
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    setSaved(false);
    if (!f.name.trim()) return setErr('Ad name is required.');
    if (!isUrl(f.url.trim())) return setErr('URL must start with http:// or https://');
    const { error } = await createClient().from('ads').update({ name: f.name.trim(), creative_type: f.type || null, creative_angle: f.angle || null, primary_text: f.text || null, headline: f.head || null, destination_url: f.url.trim() || null, status: f.status }).eq('id', a.id);
    if (error) return setErr(error.message);
    setErr(null); setSaved(true); onChange();
  };
  const del = async () => {
    if (!(await ask(`Delete "${a.name}" and its performance rows?`))) return;
    const { error } = await createClient().from('ads').delete().eq('id', a.id);
    if (error) return setErr(error.message);
    onChange();
  };
  return (
    <div className="space-y-2 rounded-md border border-champagne p-3">
      <Input aria-label="Ad name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <div className="grid grid-cols-2 gap-2">
        <select aria-label="Creative type" className={sel} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="">Creative type</option>{CREATIVES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <select aria-label="Ad status" className={sel} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{STATUSES.map((x) => <option key={x}>{x}</option>)}</select>
      </div>
      <Input aria-label="Creative angle" placeholder="Creative angle" value={f.angle} onChange={(e) => setF({ ...f, angle: e.target.value })} />
      <Input aria-label="Headline" placeholder="Headline" value={f.head} onChange={(e) => setF({ ...f, head: e.target.value })} />
      <textarea aria-label="Primary text" placeholder="Primary text" rows={3} className="w-full rounded-md border border-champagne bg-cream p-2 text-sm outline-none focus:ring-2 focus:ring-dusty" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
      <Input aria-label="Destination URL" placeholder="Destination URL" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
      {err && <p role="alert" className="text-xs text-red-700">{err}</p>}
      <div className="flex items-center gap-1"><Button variant="outline" onClick={save}>Save ad</Button><Button variant="ghost" onClick={del} aria-label={`Delete ${a.name}`}><Trash2 size={16} /></Button>{saved && <span role="status" className="text-xs text-green-800">Saved</span>}</div>
    </div>
  );
}
