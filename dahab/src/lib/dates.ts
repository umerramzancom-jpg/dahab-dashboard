// Date helpers on plain YYYY-MM-DD strings (no timezone drift).
export type Preset = 'today' | 'yesterday' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth' | 'custom';
export const PRESET_LABEL: Record<Preset, string> = { today: 'Today', yesterday: 'Yesterday', last7: 'Last 7 days', last30: 'Last 30 days', thisMonth: 'This month', lastMonth: 'Last month', custom: 'Custom range' };
const pad = (n: number) => String(n).padStart(2, '0');
/** Local calendar date of a Date as YYYY-MM-DD. */
export const localISO = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const utc = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fromUtc = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => fromUtc(utc(s) + n * 86400000);
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / 86400000) + 1;

export function presetRange(p: Exclude<Preset, 'custom'>, now: Date): { from: string; to: string } {
  const today = localISO(now);
  const y = now.getFullYear(), m = now.getMonth();
  switch (p) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const d = addDays(today, -1); return { from: d, to: d }; }
    case 'last7': return { from: addDays(today, -6), to: today };
    case 'last30': return { from: addDays(today, -29), to: today };
    case 'thisMonth': return { from: `${y}-${pad(m + 1)}-01`, to: today };
    case 'lastMonth': { const first = `${y}-${pad(m + 1)}-01`; const lastDay = addDays(first, -1); return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay }; }
  }
}
/** Every date from..to inclusive. Returns [] for an invalid or reversed range; capped to avoid runaway charts. */
export function eachDate(from: string, to: string, cap = 400): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return [];
  const n = Math.min(daysBetween(from, to), cap);
  return Array.from({ length: n }, (_, i) => addDays(from, i));
}
