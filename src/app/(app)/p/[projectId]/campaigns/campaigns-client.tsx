'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { BarChart3, ClipboardList, Pencil, Plus, Trash2 } from 'lucide-react';
import type { z } from 'zod';
import { createClient } from '@/lib/supabase/client';
import { campaignSchema } from '@/lib/schemas';
import { aggregate, campaignRows, mixedLevels, type MetricRow } from '@/lib/rollup';
import { adKpis } from '@/lib/calc';
import { fmt, fmtX } from '@/lib/money';
import type { Ad, AdSet, Campaign } from '@/lib/types';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { useProject } from '@/components/project-context';
import { Megaphone } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { useConfirm } from '@/components/confirm';

type V = z.infer<typeof campaignSchema>;
interface Props { userId: string; currency: string; products: ProductWithCosts[]; campaigns: Campaign[]; adSets: AdSet[]; ads: Ad[]; metrics: MetricRow[]; error: string | null }
const sel = 'h-10 w-full rounded-md border border-champagne bg-cream px-3 text-sm';

export function CampaignsClient({ userId, currency, products, campaigns, adSets, ads, metrics, error }: Props) {
  const ask = useConfirm();
  const router = useRouter();
  const { href } = useProject();
  const [editing, setEditing] = useState<Campaign | 'new' | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const summary = useMemo(() => new Map(campaigns.map((c) => {
    const sets = adSets.filter((s) => s.campaign_id === c.id).map((s) => ({ id: s.id, adIds: ads.filter((a) => a.ad_set_id === s.id).map((a) => a.id) }));
    const rows = metrics.filter((m) => m.campaign_id === c.id);
    const agg = aggregate(campaignRows(rows, c.id, sets));
    return [c.id, { agg, k: adKpis(agg), mixed: mixedLevels(rows), nSets: sets.length, nAds: sets.reduce((n, s) => n + s.adIds.length, 0) }];
  })), [campaigns, adSets, ads, metrics]);

  const remove = async (c: Campaign) => {
    if (!(await ask(`Delete "${c.name}" with all its ad sets, ads and performance rows? This cannot be undone.`))) return;
    const { error } = await createClient().from('campaigns').delete().eq('id', c.id);
    if (error) return setMsg(error.message);
    setMsg(null); router.refresh();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-serif text-2xl text-brown">Campaigns</h1>
        <Button onClick={() => setEditing('new')}><Plus size={16} />New campaign</Button>
      </div>
      {(error || msg) && <Notice kind="error">{error ?? msg}</Notice>}
      {editing && <CampaignForm key={editing === 'new' ? 'new' : editing.id} userId={userId} products={products} campaign={editing === 'new' ? null : editing}
        onDone={() => { setEditing(null); router.refresh(); }} onCancel={() => setEditing(null)} />}
      <Card className="overflow-x-auto p-0">
        {campaigns.length === 0 && !editing && (<EmptyState icon={<Megaphone size={22} />} title="No campaigns yet" action={<Button onClick={() => setEditing('new')}><Plus size={16} />New campaign</Button>}>A campaign groups the ads you run for one product. Create one, or connect Meta Ads under Integrations to bring your campaigns in automatically.</EmptyState>)}
        <table hidden={campaigns.length === 0 && !editing} className="w-full min-w-[820px] text-sm">
          <thead className="border-b border-champagne text-left text-xs uppercase text-brown"><tr>
            <th className="p-3">Campaign</th><th className="p-3">Structure</th><th className="p-3">Spend</th><th className="p-3">Purchases</th><th className="p-3">Attributed ROAS</th><th className="p-3">Status</th><th className="p-3" /></tr></thead>
          <tbody>
            {campaigns.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-charcoal/60">No campaigns yet. Create one, then plan its structure in the AB Testing Planner.</td></tr>}
            {campaigns.map((c) => {
              const s = summary.get(c.id)!;
              return (
                <tr key={c.id} className="border-b border-champagne/60 last:border-0">
                  <td className="p-3"><div className="font-medium">{c.name}{c.source === 'meta' && <span className="ml-2 rounded-full bg-champagne/60 px-2 py-0.5 align-middle text-[10px] font-medium uppercase text-charcoal">Meta</span>}</div><div className="text-xs text-charcoal/60">{c.budget_type} · {products.find((p) => p.id === c.product_id)?.name ?? (c.source === 'meta' ? 'No product linked yet. Edit to link one' : 'No product')}</div></td>
                  <td className="p-3">{s.nSets} ad sets, {s.nAds} ads</td>
                  <td className="p-3">{fmt(s.agg.spend, currency)}</td>
                  <td className="p-3">{s.agg.purchases}</td>
                  <td className="p-3">{fmtX(s.k.roas)}{s.mixed && <span title="Rows exist at more than one level; only the highest level present is counted." className="ml-1 text-amber-800">⚠</span>}</td>
                  <td className="p-3 capitalize">{c.status}</td>
                  <td className="p-3 text-right whitespace-nowrap">
                    <Link href={href(`/ab-testing-planner?campaign=${c.id}`)} aria-label={`Plan ${c.name}`} className="inline-flex h-10 items-center px-2 hover:bg-champagne/40 rounded-md"><ClipboardList size={16} /></Link>
                    <Link href={href(`/campaigns/${c.id}`)} aria-label={`Results ${c.name}`} className="inline-flex h-10 items-center px-2 hover:bg-champagne/40 rounded-md"><BarChart3 size={16} /></Link>
                    <Button variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}><Pencil size={16} /></Button>
                    {c.source !== 'meta' && <Button variant="ghost" aria-label={`Delete ${c.name}`} onClick={() => remove(c)}><Trash2 size={16} /></Button>}
                  </td>
                </tr>);
            })}
          </tbody>
        </table>
      </Card>
      <p className="text-xs text-charcoal/60">Spend and ROAS here are Meta-attributed figures you entered, not collected revenue. ⚠ means that campaign has rows at more than one level (campaign, ad set, ad). To avoid double counting only the highest level present is used, so enter one level consistently.</p>
    </div>
  );
}

function CampaignForm({ userId, products, campaign, onDone, onCancel }: { userId: string; products: ProductWithCosts[]; campaign: Campaign | null; onDone: () => void; onCancel: () => void }) {
  const { project } = useProject();
  const imported = campaign?.source === 'meta';
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<V>({
    resolver: zodResolver(campaignSchema),
    defaultValues: {
      name: campaign?.name ?? '', productId: campaign?.product_id ?? '', objective: campaign?.objective ?? '', budgetType: campaign?.budget_type ?? 'ABO',
      status: campaign?.status ?? 'draft', startDate: campaign?.start_date ?? '', endDate: campaign?.end_date ?? '',
      winningMultiplier: String(campaign?.winning_multiplier ?? 2), minPurchases: String(campaign?.min_purchases ?? 10),
      minSpend: String(campaign?.min_spend ?? 0), minDays: String(campaign?.min_days ?? 3),
    },
  });
  const onSubmit = async (v: V) => {
    setError(null);
    const rules = { winning_multiplier: Number(v.winningMultiplier), min_purchases: Number(v.minPurchases), min_spend: Number(v.minSpend), min_days: Number(v.minDays) };
    // An imported (Meta) campaign belongs to Meta: only the product link and the user's own winner rules are saved.
    const f = imported ? { product_id: v.productId || null, ...rules } : { name: v.name, product_id: v.productId || null, objective: v.objective || null, budget_type: v.budgetType, status: v.status,
      start_date: v.startDate || null, end_date: v.endDate || null, ...rules };
    const q = createClient().from('campaigns');
    const { error } = campaign ? await q.update(f).eq('id', campaign.id) : await q.insert({ ...f, user_id: userId, project_id: project.id });
    if (error) return setError(error.message);
    onDone();
  };
  return (
    <Card>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <h2 className="font-medium">{campaign ? `Edit ${campaign.name}` : 'New campaign'}</h2>
        {error && <Notice kind="error">{error}</Notice>}
        {imported && <Notice kind="ok">This campaign is imported from Meta, so its name, status, dates and results are managed there. Link it to a product and set your own winner rules below.</Notice>}
        <div className="grid gap-3 md:grid-cols-3">
          <Field label="Campaign name" error={errors.name?.message}><Input disabled={imported} {...register('name')} /></Field>
          <Field label="Product being tested" error={errors.productId?.message}>
            <select className={sel} {...register('productId')}><option value="">None</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="Objective" error={errors.objective?.message}><Input disabled={imported} placeholder="e.g. Sales" {...register('objective')} /></Field>
          <Field label="Budget type"><select disabled={imported} className={sel} {...register('budgetType')}><option value="ABO">ABO (ad set budgets)</option><option value="CBO">CBO (campaign budget)</option></select></Field>
          <Field label="Status"><select disabled={imported} className={sel} {...register('status')}>{['draft', 'active', 'paused', 'completed'].map((s) => <option key={s}>{s}</option>)}</select></Field>
          <span />
          <Field label="Start date" error={errors.startDate?.message}><Input disabled={imported} type="date" {...register('startDate')} /></Field>
          <Field label="End date" error={errors.endDate?.message}><Input disabled={imported} type="date" {...register('endDate')} /></Field>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">Winner rules for this campaign</h3>
          <div className="grid gap-3 md:grid-cols-4">
            <Field label="Winning ROAS multiplier (× breakeven)" error={errors.winningMultiplier?.message}><Input inputMode="decimal" {...register('winningMultiplier')} /></Field>
            <Field label="Min purchases" error={errors.minPurchases?.message}><Input inputMode="numeric" {...register('minPurchases')} /></Field>
            <Field label="Min ad spend" error={errors.minSpend?.message}><Input inputMode="decimal" {...register('minSpend')} /></Field>
            <Field label="Min days with spend" error={errors.minDays?.message}><Input inputMode="numeric" {...register('minDays')} /></Field>
          </div>
          <p className="mt-1 text-xs text-charcoal/60">Your own testing thresholds, not industry rules. Tune them to your volume.</p>
        </div>
        <div className="flex gap-2"><Button type="submit" loading={isSubmitting}>{isSubmitting ? 'Saving…' : 'Save campaign'}</Button><Button type="button" variant="outline" onClick={onCancel}>Cancel</Button></div>
      </form>
    </Card>
  );
}
