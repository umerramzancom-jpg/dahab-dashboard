import { csvCell } from './csv';
const r4 = (v: string | number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : v);
/** Browser-side CSV download. UTF-8 BOM so Excel reads it correctly; formula-looking text is neutralised. */
export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  const text = '\uFEFF' + [headers, ...rows.map((r) => r.map(r4))].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}
