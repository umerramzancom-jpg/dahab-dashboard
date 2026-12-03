'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download, FileText } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { REPORT_CSV_HEADERS, buildCampaignReport, reportCsvRows, type ReportRow } from '@/lib/campaign-report';
import { VERDICT_LABEL, VERDICT_TONE } from '@/lib/enums';
import { downloadCsv } from '@/lib/download';
import { localISO } from '@/lib/dates';
import { fmt, fmtPct, fmtX, num } from '@/lib/money';
import type { Order } from '@/lib/orders';
import type { MetricRow } from '@/lib/rollup';
import type { Ad, AdSet, Campaign } from '@/lib/types';
import type { ProductWithCosts } from '@/lib/load';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Input, Notice } from '@/components/ui/input';
import { Metric } from '@/components/metric';
import { useProject } from '@/components/project-context';
import { Result } from '@/components/toast';
import { usePending } from '@/lib/use-pending';

interface Props { currency: string; campaign: Campaign; product: ProductWithCosts | null; adSets: AdSet[]; ads: Ad[]; metrics: MetricRow[]; orders: Order[]; error: string | null }
const OPT = { countShipping: true, writeOffReturnedCost: false };

export function ResultsClient({ currency, campaign, product, adSets, ads, metrics, orders, error }: Props) {
  const router = useRouter();
  const { project, href } = useProject();
  const [t, setT] = useState({ mult: String(campaign.winning_multiplier), minP: String(campaign.min_purchases), minS: String(campaign.min_spend), minD: String(campaign.min_days) });
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);

  const mult = num(t.mult), minP = num(t.minP), minS = num(t.minS), minD = num(t.minD);
  const rulesOk = mult !== null && mult > 0 && minP !== null && minP >= 0 && Number.isInteger(minP) && minS !== null && minS >= 0 && minD !== null && minD >= 0 && Number.isInteger(minD);
  const rules = { multiplier: mult ?? 2, minPurchases: minP ?? 0, minSpend: minS ?? 0, minDays: minD ?? 0 };

  const rep = useMemo(() => buildCampaignReport({
    campaign, product: product && { name: product.name, selling_price: product.selling_price, costs: product.costs }, adSets, ads, metrics, orders, rules, opt: OPT,
  }), [campaign, product, adSets, ads, metrics, orders, mult, minP, minS, minD]); // eslint-disable-line react-hooks/exhaustive-deps
  const { ue, be, target, total, real } = rep;

  const _saveRules = async () => {
    if (!rulesOk) return setMsg({ kind: 'error', text: 'Check the thresholds: multiplier above 0, whole numbers for purchases and days, spend 0 or more.' });
    const { error } = await createClient().from('campaigns').update({ winning_multiplier: mult, min_purchases: minP, min_spend: minS, min_days: minD }).eq('id', campaign.id);
    setMsg(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: 'Thresholds saved to this campaign.' }); router.refresh();
  };
  const [saveRules, saveRulesBusy] = usePending(_saveRules);
  const exportCsv = () => downloadCsv(`andaza-${campaign.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-results.csv`, REPORT_CSV_HEADERS, reportCsvRows(rep));
  const exportPdf = async () => {
    setPdfBusy(true);
    try {
      const { downloadCampaignPdf } = await import('@/lib/pdf');
      await downloadCampaignPdf({ campaignName: campaign.name, status: campaign.status, budgetType: campaign.budget_type, startDate: campaign.start_date, endDate: campaign.end_date, productName: product?.name ?? null, currency,
        multiplier: rules.multiplier, minPurchases: rules.minPurchases, minSpend: rules.minSpend, minDays: rules.minDays, countShipping: OPT.countShipping, report: rep, generatedAt: localISO(new Date(), project.timezone), projectName: project.name });
    } catch (e) { setMsg({ kind: 'error', text: `Could not create the PDF: ${e instanceof Error ? e.message : 'unknown error'}` }); }
    setPdfBusy(false);
  };

  const table = (items: ReportRow[], first: string, grouped = false) => (
    <Card className="overflow-x-auto p-0">
      <table className="w-full min-w-[1100px] text-sm">
        <thead className="border-b border-champagne text-left text-xs uppercase text-brown"><tr>
          {[first, 'Spend', 'Purchases', 'Attributed value', 'ROAS', 'CPA', 'CTR', 'CPC', 'CPM', 'Cancel/RTO', 'Est. contribution after ads', 'Days', 'Status'].map((h) => <th key={h} className="p-2">{h}</th>)}</tr></thead>
        <tbody>
          {items.length === 0 && <tr><td colSpan={13} className="p-6 text-center text-charcoal/60">Nothing to show yet.</td></tr>}
          {items.map((it, i) => [
            grouped && it.group !== items[i - 1]?.group && <tr key={`g-${it.key}`} className="bg-champagne/30"><td colSpan={13} className="p-2 text-xs font-medium uppercase text-brown">Audience: {it.group}</td></tr>,
            <tr key={it.key} className="border-b border-champagne/60 last:border-0">
              <td className="p-2"><div className="font-medium">{it.title}</div>{it.sub && <div className="text-xs text-charcoal/60">{it.sub}</div>}</td>
              <td className="p-2">{fmt(it.agg.spend, currency)}</td><td className="p-2">{it.agg.purchases}</td><td className="p-2">{fmt(it.agg.value, currency)}</td>
              <td className="p-2">{fmtX(it.k.roas)}</td><td className="p-2">{fmt(it.k.cpa, currency)}</td><td className="p-2">{fmtPct(it.k.ctr)}</td><td className="p-2">{fmt(it.k.cpc, currency)}</td><td className="p-2">{fmt(it.k.cpm, currency)}</td>
              <td className="p-2">{fmtPct(it.lostPct)}</td><td className={`p-2 ${it.est !== null && it.est < 0 ? 'text-red-800' : ''}`}>{fmt(it.est, currency)}</td><td className="p-2">{it.agg.days}</td>
              <td className="p-2">{it.verdict === 'setup' ? <span className="text-xs text-amber-800">Set product costs</span> : <span className={`rounded px-2 py-1 text-xs ${VERDICT_TONE[it.verdict]}`}>{VERDICT_LABEL[it.verdict]}</span>}</td>
            </tr>,
          ])}
        </tbody>
      </table>
    </Card>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div><Link href={href('/campaigns')} className="text-sm underline">← Campaigns</Link><h1 className="font-serif text-2xl text-brown">{campaign.name}: results</h1></div>
        <div className="flex gap-2"><Button variant="outline" onClick={exportCsv}><Download size={16} />Export CSV</Button><Button onClick={exportPdf} disabled={pdfBusy}><FileText size={16} />{pdfBusy ? 'Building PDF…' : 'Download PDF report'}</Button></div>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {!product && <Notice kind="error">No product is linked to this campaign, so breakeven and winner status cannot be calculated. Link one on the Campaigns page.</Notice>}
      {product && !ue && <Notice kind="error">{product.name} has no saved costs. Add them on Unit Economics to get breakeven and winner status.</Notice>}
      {ue && !ue.viable && <Notice kind="error">{product?.name} has zero or negative contribution before advertising: not viable for paid acquisition, so nothing can be a winner.</Notice>}
      {rep.mixed && <Notice kind="error">This campaign has rows at more than one level (campaign, ad set, ad). Totals use only the highest level present for each part, so lower-level rows may not appear in totals. Enter one level consistently.</Notice>}
      <Notice kind="ok">Results use Meta-attributed numbers. Attribution windows and reporting delays can change recent days, and attributed value is not collected revenue. Estimated contribution = (attributed value − refunds) × the product&apos;s margin − spend; the real-results card below uses actual orders.</Notice>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label="Spend" value={fmt(total.agg.spend, currency)} /><Metric label="Attributed value" value={fmt(total.agg.value, currency)} />
        <Metric label="Attributed ROAS" value={fmtX(total.k.roas)} help={`${total.agg.purchases} purchases · CPA ${fmt(total.k.cpa, currency)}`} />
        <Metric label="Est. contribution after ads" value={fmt(total.est, currency)} tone={total.est !== null && total.est < 0 ? 'bad' : undefined} />
        <Metric label="Breakeven ROAS" value={be === null ? '—' : fmtX(be)} /><Metric label={`Winning target (× ${t.mult || '?'})`} value={target === null ? '—' : fmtX(target)} />
      </div>

      <Card className="space-y-2">
        <h2 className="font-medium">Real results (orders tagged to this campaign)</h2>
        {real.orders === 0 ? <p className="text-sm text-charcoal/70">No orders are tagged with this campaign yet. Tag them on Orders &amp; Returns to see real revenue and profit here.</p> : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Metric label="Orders / sales" value={`${real.orders} / ${real.sales}`} help="Successful = delivered + collected" />
            <Metric label="Net collected revenue" value={fmt(real.revenueBase, currency)} />
            <Metric label="Contribution before ads" value={fmt(real.contribution, currency)} tone={real.contribution < 0 ? 'bad' : undefined} />
            <Metric label="Net profit after ads" value={fmt(real.netProfit, currency)} tone={real.netProfit < 0 ? 'bad' : 'good'} help={`Margin ${fmtPct(real.netMarginPct)}`} />
            <Metric label="Real ROAS" value={fmtX(real.adSpend > 0 ? real.revenueBase / real.adSpend : null)} />
          </div>)}
      </Card>

      <Card className="space-y-3">
        <h2 className="font-medium">Winner rules</h2>
        <div className="grid gap-2 sm:grid-cols-4">
          <Field label="Multiplier × breakeven"><Input inputMode="decimal" value={t.mult} onChange={(e) => setT({ ...t, mult: e.target.value })} /></Field>
          <Field label="Min purchases"><Input inputMode="numeric" value={t.minP} onChange={(e) => setT({ ...t, minP: e.target.value })} /></Field>
          <Field label={`Min spend (${currency})`}><Input inputMode="decimal" value={t.minS} onChange={(e) => setT({ ...t, minS: e.target.value })} /></Field>
          <Field label="Min days with spend"><Input inputMode="numeric" value={t.minD} onChange={(e) => setT({ ...t, minD: e.target.value })} /></Field>
        </div>
        <ul className="list-disc space-y-1 pl-5 text-xs text-charcoal/70">
          <li><strong>Below breakeven:</strong> ROAS under breakeven with enough spend and purchases to judge.</li>
          <li><strong>Needs more data:</strong> not enough spend or purchases yet, or above breakeven but under target.</li>
          <li><strong>Potential winner:</strong> at or above target, but a minimum (purchases, spend or days) isn&apos;t met, or estimated contribution after ads is not positive.</li>
          <li><strong>Confirmed testing winner:</strong> at or above target, all minimums met, and estimated contribution after ads is positive. It is a testing label, not a guarantee of future profit.</li>
        </ul>
        <div className="flex items-center gap-2"><Button onClick={saveRules} loading={saveRulesBusy}>Save thresholds</Button><Result msg={msg} /></div>
        <p className="text-xs text-charcoal/60">Changes apply to the tables, CSV and PDF immediately; Save keeps them for next time.</p>
      </Card>

      <h2 className="font-medium">Audience performance (ad sets)</h2>{table(rep.audiences, 'Ad set')}
      <h2 className="font-medium">Creative performance (ads, grouped by audience)</h2>{table(rep.creatives, 'Ad', true)}
      <h2 className="font-medium">Creative type summary</h2>{table(rep.byType, 'Creative type')}
    </div>
  );
}
