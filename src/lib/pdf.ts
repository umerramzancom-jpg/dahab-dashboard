// Per-campaign PDF report (client-side, jsPDF). Figures come from buildCampaignReport so they match the screen and CSV.
import type { jsPDF } from 'jspdf';
import type { ReportRow, buildCampaignReport } from './campaign-report.ts';
import { fmt, fmtPct, fmtX } from './money.ts';

type Report = ReturnType<typeof buildCampaignReport>;
export interface PdfInput {
  projectName: string; campaignName: string; status: string; budgetType: string; startDate: string | null; endDate: string | null;
  productName: string | null; currency: string; multiplier: number; minPurchases: number; minSpend: number; minDays: number;
  countShipping: boolean; report: Report; generatedAt: string;
}
const VERDICT: Record<string, string> = {
  below_breakeven: 'Below breakeven', needs_more_data: 'Needs more data', potential_winner: 'Potential winner', confirmed_winner: 'Confirmed testing winner',
  no_viable_breakeven: 'No viable breakeven', setup: 'Set product costs',
};
const ascii = (s: string) => s.replace(/\u00A0/g, ' ').replace(/\u00B7/g, '-').replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7E\u00A3\u20AC]/g, '?');

export async function buildCampaignPdf(i: PdfInput): Promise<jsPDF> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const cur = i.currency, m = (v: number | null) => ascii(fmt(v, cur));
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 14;
  const lastY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  let y = 16;
  const ensure = (need: number) => { if (y + need > H - 14) { doc.addPage(); y = 16; } };
  const heading = (t: string) => { ensure(14); doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(107, 74, 58); doc.text(t, M, y); y += 5; doc.setTextColor(43, 43, 43); };
  const para = (t: string, size = 8.5) => { doc.setFont('helvetica', 'normal'); doc.setFontSize(size); const lines = doc.splitTextToSize(ascii(t), W - 2 * M); ensure(lines.length * 4 + 2); doc.text(lines, M, y); y += lines.length * 4 + 2; };
  const table = (head: string[], body: string[][], opts: Record<string, unknown> = {}) => {
    ensure(20);
    autoTable(doc, { startY: y, head: [head], body, theme: 'grid', styles: { fontSize: 8, cellPadding: 1.6, textColor: [43, 43, 43] }, headStyles: { fillColor: [107, 74, 58], textColor: 255 }, margin: { left: M, right: M }, ...opts });
    y = lastY() + 6;
  };

  doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(107, 74, 58); doc.text('ProfitPilot  |  Campaign report', M, y); y += 7;
  doc.setTextColor(43, 43, 43); doc.setFontSize(13); doc.text(ascii(i.campaignName), M, y); y += 5;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(ascii(`Project: ${i.projectName} | ${i.budgetType} | ${i.status} | ${i.startDate ?? 'no start'} to ${i.endDate ?? 'open'} | Product: ${i.productName ?? 'not linked'} | Generated ${i.generatedAt}`), M, y); y += 8;

  const r = i.report, t = r.total;
  heading('Attributed results (Meta-reported)');
  table(['Spend', 'Attributed value', 'Purchases', 'Attributed ROAS', 'CPA', 'Breakeven ROAS', `Winning ROAS (x${i.multiplier})`, 'Est. contribution after ads'],
    [[m(t.agg.spend), m(t.agg.value), String(t.agg.purchases), fmtX(t.k.roas), m(t.k.cpa), r.be === null ? 'n/a' : fmtX(r.be), r.target === null ? 'n/a' : fmtX(r.target), m(t.est)]]);

  heading('Real results from orders tagged to this campaign');
  const p = r.real;
  table(['Orders', 'Successful sales', 'Net collected revenue', i.countShipping ? 'Shipping charged' : 'Shipping (not counted)', 'Contribution before ads', 'Ad spend', 'Net profit after ads', 'Net margin'],
    [[String(p.orders), String(p.sales), m(p.netCollected), m(i.countShipping ? p.shippingRevenue : 0), m(p.contribution), m(p.adSpend), m(p.netProfit), fmtPct(p.netMarginPct)]]);
  if (p.orders === 0) para('No orders are tagged to this campaign, so real revenue is zero and net profit shows only the ad spend. Tag orders on Orders & Returns to see real results.');
  para('Successful sale = delivered and payment collected. Courier, RTO, return and fee costs are counted on every order they were entered on. Only orders tagged with this campaign are included.');

  const rowsOf = (items: ReportRow[], grouped: boolean) => items.map((x) => [ascii(grouped && x.group ? `${x.group} / ${x.title}` : x.title), ascii(x.sub), m(x.agg.spend), String(x.agg.purchases), m(x.agg.value), fmtX(x.k.roas), m(x.k.cpa), fmtPct(x.k.ctr), m(x.est), String(x.agg.days), VERDICT[x.verdict]]);
  const head = ['Name', 'Type', 'Spend', 'Purch.', 'Attrib. value', 'ROAS', 'CPA', 'CTR', 'Est. contribution', 'Days', 'Status'];
  heading('Audience performance (ad sets)'); table(head, rowsOf(r.audiences, false));
  heading('Creative performance (ads)'); table(head, rowsOf(r.creatives, true));
  heading('Creative type summary'); table(head, rowsOf(r.byType, false));

  heading('Winner rules and notes');
  para(`Thresholds for this campaign: winning ROAS = breakeven x ${i.multiplier}; minimum ${i.minPurchases} purchases, ${m(i.minSpend)} spend and ${i.minDays} days with spend. A confirmed winner also needs positive estimated contribution after ads. These are your own testing thresholds, not industry standards, and a winner label is not a guarantee of future profit.`);
  para('Attribution windows and reporting delays can change Meta-reported numbers for several days. Attributed value is not collected revenue. Estimated contribution = (attributed value - refunds) x product margin - spend; use the real results section for actual profit.');
  if (r.mixed) para('Warning: this campaign has rows at more than one level (campaign, ad set, ad). Totals use only the highest level present to avoid double counting.');
  const pages = doc.getNumberOfPages();
  for (let n = 1; n <= pages; n++) { doc.setPage(n); doc.setFontSize(7.5); doc.setTextColor(120); doc.text(`ProfitPilot  |  ${ascii(i.projectName)}  |  page ${n} of ${pages}`, M, H - 7); }
  return doc;
}
export async function downloadCampaignPdf(i: PdfInput) {
  const doc = await buildCampaignPdf(i);
  doc.save(`profitpilot-${i.campaignName.replace(/[^a-z0-9]+/gi, '-').toLowerCase().replace(/^-|-$/g, '') || 'campaign'}-report.pdf`);
}
