'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Download, Pencil, Trash2 } from 'lucide-react';
import { downloadCsv } from '@/lib/download';
import { localISO } from '@/lib/dates';
import type { z } from 'zod';
import { createClient } from '@/lib/supabase/client';
import { metricSchema } from '@/lib/schemas';
import { adKpis } from '@/lib/calc';
import { aggregate, campaignRows, rowLevel, type MetricRow } from '@/lib/rollup';
import { labelOf, CREATIVES, TARGETING } from '@/lib/enums';
import { fmt, fmtNum, fmtPct, fmtX } from '@/lib/money';
import type { Ad, AdSet, Campaign } from '@/lib/types';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { useProject } from '@/components/project-context';
import { Result } from '@/components/toast';
import { Target } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { useConfirm } from '@/components/confirm';

type V = z.infer<typeof metricSchema>;
interface Props { userId: string; currency: string; products: ProductWithCosts[]; campaigns: Campaign[]; adSets: AdSet[]; ads: Ad[]; metrics: MetricRow[]; error: string | null }
const sel = 'h-10 w-full rounded-md border border-champagne bg-cream px-2 text-sm';
const EMPTY: V = { date: '', campaignId: '', adSetId: '', adId: '', productId: '', spend: '0', impressions: '0', reach: '0', clicks: '0', lpv: '0', atc: '0', ic: '0', purchases: '0', value: '0', refunds: '0', cancelled: '0', rto: '0' };
const LEVEL = { ad: 'Ad', adset: 'Ad set', campaign: 'Campaign' } as const;
const kpiOf = (r: MetricRow) => adKpis({ spend: r.spend, impressions: r.impressions, reach: r.reach, clicks: r.link_clicks, lpv: r.landing_page_views, purchases: r.purchases, value: r.attributed_value });

export function PerformanceClient({ userId, currency, products, campaigns, adSets, ads, metrics, error }: Props) {
  const ask = useConfirm();
  const router = useRouter();
  const { project, href } = useProject();
  const today = () => localISO(new Date(), project.timezone); // the project's calendar date
  const [editingId, setEditingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [fCamp, setFCamp] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const { register, handleSubmit, watch, reset, setValue, getValues, formState: { errors, isSubmitting } } = useForm<V>({ resolver: zodResolver(metricSchema), defaultValues: EMPTY });
  useEffect(() => { if (!getValues('date')) setValue('date', today()); }, [getValues, setValue]); // set after mount so server and browser dates cannot disagree
  const w = watch();
  const setsFor = adSets.filter((s) => s.campaign_id === w.campaignId);
  const adsFor = ads.filter((a) => a.ad_set_id === w.adSetId);

  const n = (s: string) => Number(s) || 0;
  const warns: string[] = [];
  if (n(w.clicks) > n(w.impressions)) warns.push('Link clicks exceed impressions.');
  if (n(w.reach) > n(w.impressions)) warns.push('Reach exceeds impressions.');
  if (n(w.lpv) > n(w.clicks)) warns.push('Landing page views exceed link clicks (possible, but check).');
  if (n(w.purchases) > 0 && n(w.value) === 0) warns.push('Purchases entered with zero purchase value.');
  if (n(w.purchases) === 0 && n(w.value) > 0) warns.push('Purchase value entered with zero purchases.');

  const onCampaign = (id: string) => { setValue('adSetId', ''); setValue('adId', ''); const p = campaigns.find((c) => c.id === id)?.product_id; setValue('productId', p ?? ''); };

  const onSubmit = async (v: V) => {
    setMsg(null);
    const adSetId = v.adId ? ads.find((a) => a.id === v.adId)?.ad_set_id ?? '' : v.adSetId;
    const f = {
      metric_date: v.date, campaign_id: v.campaignId, ad_set_id: adSetId || null, ad_id: v.adId || null, product_id: v.productId || null,
      spend: Number(v.spend), impressions: Number(v.impressions), reach: Number(v.reach), link_clicks: Number(v.clicks), landing_page_views: Number(v.lpv),
      add_to_carts: Number(v.atc), initiate_checkouts: Number(v.ic), purchases: Number(v.purchases), attributed_value: Number(v.value),
      refunds: Number(v.refunds), cancelled_orders: Number(v.cancelled), rto_orders: Number(v.rto),
    };
    const q = createClient().from('daily_ad_metrics');
    // Imported (Meta) rows: only the product link and the counts Meta cannot know (refunds, cancellations, RTO) are saved.
    const editingRow = editingId ? metrics.find((m) => m.id === editingId) : undefined;
    if (editingRow?.source === 'meta') {
      const { error } = await q.update({ product_id: f.product_id, refunds: f.refunds, cancelled_orders: f.cancelled_orders, rto_orders: f.rto_orders }).eq('id', editingRow.id);
      if (error) return setMsg({ kind: 'error', text: error.message });
      setMsg({ kind: 'ok', text: 'Row updated.' }); setEditingId(null); reset({ ...EMPTY, date: v.date }); router.refresh(); return;
    }
    const { error } = editingId ? await q.update(f).eq('id', editingId) : await q.insert({ ...f, user_id: userId, project_id: project.id });
    if (error) return setMsg({ kind: 'error', text: error.code === '23505' ? 'A row for this campaign / ad set / ad on this date already exists. Edit that row instead of adding another.' : error.message });
    setMsg({ kind: 'ok', text: editingId ? 'Row updated.' : 'Row saved.' });
    setEditingId(null); reset({ ...EMPTY, date: v.date, campaignId: v.campaignId, adSetId: v.adSetId, productId: v.productId }); router.refresh();
  };
  const edit = (r: MetricRow) => {
    setEditingId(r.id); setMsg(null);
    reset({ date: r.metric_date, campaignId: r.campaign_id ?? '', adSetId: r.ad_set_id ?? '', adId: r.ad_id ?? '', productId: r.product_id ?? '', spend: String(r.spend), impressions: String(r.impressions), reach: String(r.reach), clicks: String(r.link_clicks), lpv: String(r.landing_page_views), atc: String(r.add_to_carts), ic: String(r.initiate_checkouts), purchases: String(r.purchases), value: String(r.attributed_value), refunds: String(r.refunds), cancelled: String(r.cancelled_orders), rto: String(r.rto_orders) });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const del = async (r: MetricRow) => {
    if (!(await ask(`Delete the ${r.metric_date} row?`))) return;
    const { error } = await createClient().from('daily_ad_metrics').delete().eq('id', r.id);
    if (error) return setMsg({ kind: 'error', text: error.message });
    router.refresh();
  };

  const rows = useMemo(() => metrics.filter((r) => (!fCamp || r.campaign_id === fCamp) && (!from || r.metric_date >= from) && (!to || r.metric_date <= to)), [metrics, fCamp, from, to]);
  const totals = useMemo(() => {
    if (!fCamp) return null;
    const sets = adSets.filter((s) => s.campaign_id === fCamp).map((s) => ({ id: s.id, adIds: ads.filter((a) => a.ad_set_id === s.id).map((a) => a.id) }));
    const agg = aggregate(campaignRows(rows, fCamp, sets));
    return { agg, k: adKpis(agg) };
  }, [rows, fCamp, adSets, ads]);
  const name = (list: { id: string; name: string }[], id: string | null) => list.find((x) => x.id === id)?.name ?? '—';
  const exportCsv = () => downloadCsv('andaza-ad-performance.csv',
    ['date', 'campaign', 'ad_set', 'ad', 'level', 'audience', 'creative', 'spend', 'impressions', 'reach', 'link_clicks', 'landing_page_views', 'add_to_carts', 'initiate_checkouts', 'purchases', 'attributed_value', 'refunds', 'cancelled_orders', 'rto_orders', 'roas', 'cpa', 'ctr_pct', 'cpc', 'cpm', 'conversion_rate_pct', 'frequency', 'aov'],
    rows.map((r) => { const k = kpiOf(r); const s = adSets.find((x) => x.id === r.ad_set_id); const a = ads.find((x) => x.id === r.ad_id);
      return [r.metric_date, name(campaigns, r.campaign_id), name(adSets, r.ad_set_id), name(ads, r.ad_id), LEVEL[rowLevel(r)], s ? labelOf(TARGETING, s.targeting_type) : '', a ? labelOf(CREATIVES, a.creative_type) : '',
        r.spend, r.impressions, r.reach, r.link_clicks, r.landing_page_views, r.add_to_carts, r.initiate_checkouts, r.purchases, r.attributed_value, r.refunds, r.cancelled_orders, r.rto_orders, k.roas, k.cpa, k.ctr, k.cpc, k.cpm, k.convRate, k.frequency, k.aov]; }));

  if (campaigns.length === 0) return <Card><p className="text-sm">Create a campaign first on the <Link className="underline" href={href('/campaigns')}>Campaigns</Link> page.</p></Card>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h1 className="font-serif text-2xl text-brown">Ad Performance</h1><Button variant="outline" onClick={exportCsv} disabled={rows.length === 0}><Download size={16} />Export CSV (filtered rows)</Button></div>
      <Notice kind="ok">Everything here is what Meta reports (attributed), not collected revenue. Real collected revenue, refunds and RTO costs come from Orders &amp; Returns. Attribution windows and reporting delays can change these numbers for several days.</Notice>
      {error && <Notice kind="error">{error}</Notice>}
      <Card>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <h2 className="font-medium">{editingId ? 'Edit row' : 'Add daily results'}</h2>
          <div className="grid gap-3 md:grid-cols-5">
            <Field label="Date" error={errors.date?.message}><Input type="date" {...register('date')} /></Field>
            <Field label="Campaign" error={errors.campaignId?.message}>
              <select className={sel} {...register('campaignId', { onChange: (e) => onCampaign(e.target.value) })}><option value="">Choose…</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field label="Ad set (optional)">
              <select className={sel} disabled={!w.campaignId} {...register('adSetId', { onChange: () => setValue('adId', '') })}><option value="">Campaign-level row</option>{setsFor.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
            <Field label="Ad (optional)">
              <select className={sel} disabled={!w.adSetId} {...register('adId')}><option value="">Ad-set-level row</option>{adsFor.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
            <Field label="Product">
              <select className={sel} {...register('productId')}><option value="">None</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3 md:grid-cols-6">
            {([['spend', `Amount spent (${currency})`], ['impressions', 'Impressions'], ['reach', 'Reach'], ['clicks', 'Link clicks'], ['lpv', 'Landing page views'], ['atc', 'Add to carts'], ['ic', 'Initiate checkouts'], ['purchases', 'Purchases'], ['value', 'Purchase conversion value'], ['refunds', 'Refunds'], ['cancelled', 'Cancelled orders'], ['rto', 'RTO orders']] as const).map(([k, l]) => (
              <Field key={k} label={l} error={errors[k]?.message}><Input inputMode="decimal" {...register(k)} /></Field>
            ))}
          </div>
          {warns.length > 0 && <Notice kind="error">Check these (you can still save): {warns.join(' ')}</Notice>}
          <p className="text-xs text-charcoal/60">One row per campaign, ad set or ad per day. Pick the same level every day, since totals use the highest level present to avoid double counting. Audience and creative come from the ad set and ad you pick.</p>
          <div className="flex gap-2"><Button type="submit" loading={isSubmitting}>{isSubmitting ? 'Saving…' : editingId ? 'Update row' : 'Save row'}</Button>
            {editingId && <Button type="button" variant="outline" onClick={() => { setEditingId(null); reset({ ...EMPTY, date: today() }); }}>Cancel edit</Button>}</div>
        </form>
        <div className="mt-3 empty:hidden"><Result msg={msg} /></div>
      </Card>

      <div className="flex flex-wrap items-end gap-2">
        <Field label="Campaign"><select className={sel} value={fCamp} onChange={(e) => setFCamp(e.target.value)}><option value="">All campaigns</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {totals && (
        <Card className="grid gap-2 text-sm sm:grid-cols-4 lg:grid-cols-8">
          {([['Spend', fmt(totals.agg.spend, currency)], ['Attributed value', fmt(totals.agg.value, currency)], ['Purchases', String(totals.agg.purchases)], ['ROAS', fmtX(totals.k.roas)], ['CPA', fmt(totals.k.cpa, currency)], ['CTR', fmtPct(totals.k.ctr)], ['CPM', fmt(totals.k.cpm, currency)], ['Frequency', fmtNum(totals.k.frequency)]] as const).map(([l, v]) => <div key={l}><div className="text-xs uppercase text-brown">{l}</div><div className="font-medium">{v}</div></div>)}
        </Card>
      )}
      <Card className="overflow-x-auto p-0">
        {metrics.length === 0 && (<EmptyState icon={<Target size={22} />} title="No ad results yet" action={<Link href={href('/integrations')} className="inline-flex h-10 items-center rounded-md bg-brown px-4 text-sm font-medium text-cream hover:bg-brown/90">Connect Meta Ads</Link>}>Add a day of results with the form above, or connect Meta Ads under Integrations to import spend and purchases for every campaign automatically.</EmptyState>)}
        <table hidden={metrics.length === 0} className="w-full min-w-[1400px] text-sm">
          <thead className="border-b border-champagne text-left text-xs uppercase text-brown"><tr>
            {['Date', 'Campaign', 'Ad set', 'Ad', 'Level', 'Audience', 'Creative', 'Spend', 'Purchases', 'Attributed value', 'ROAS', 'CPA', 'CTR', 'CPC', 'CPM', 'Conv.', 'Freq.', 'AOV', ''].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={19} className="p-6 text-center text-charcoal/60">No rows yet.</td></tr>}
            {rows.slice(0, 200).map((r) => {
              const k = kpiOf(r); const s = adSets.find((x) => x.id === r.ad_set_id); const a = ads.find((x) => x.id === r.ad_id);
              return (
                <tr key={r.id} className="border-b border-champagne/60 last:border-0">
                  <td className="p-2">{r.metric_date}</td><td className="p-2">{name(campaigns, r.campaign_id)}</td><td className="p-2">{name(adSets, r.ad_set_id)}</td><td className="p-2">{name(ads, r.ad_id)}</td>
                  <td className="p-2">{LEVEL[rowLevel(r)]}</td><td className="p-2">{s ? labelOf(TARGETING, s.targeting_type) : '—'}</td><td className="p-2">{a ? labelOf(CREATIVES, a.creative_type) : '—'}</td>
                  <td className="p-2">{fmt(r.spend, currency)}</td><td className="p-2">{r.purchases}</td><td className="p-2">{fmt(r.attributed_value, currency)}</td>
                  <td className="p-2">{fmtX(k.roas)}</td><td className="p-2">{fmt(k.cpa, currency)}</td><td className="p-2">{fmtPct(k.ctr)}</td><td className="p-2">{fmt(k.cpc, currency)}</td><td className="p-2">{fmt(k.cpm, currency)}</td>
                  <td className="p-2">{fmtPct(k.convRate)}</td><td className="p-2">{fmtNum(k.frequency)}</td><td className="p-2">{fmt(k.aov, currency)}</td>
                  <td className="p-2 whitespace-nowrap"><Button variant="ghost" aria-label="Edit row" onClick={() => edit(r)}><Pencil size={16} /></Button>{r.source === 'meta' ? <span title="Imported from Meta: spend, clicks and purchases are read-only. You can edit refunds, cancellations and RTO." className="ml-2 rounded-full bg-champagne/60 px-2 py-0.5 text-[10px] font-medium uppercase">Meta</span> : <Button variant="ghost" aria-label="Delete row" onClick={() => del(r)}><Trash2 size={16} /></Button>}</td>
                </tr>);
            })}
          </tbody>
        </table>
      </Card>
      {rows.length > 200 && <p className="text-xs text-charcoal/60">Showing the 200 most recent of {rows.length} rows. Narrow with the filters above. Totals use all filtered rows.</p>}
    </div>
  );
}
