// Date helpers on plain YYYY-MM-DD strings (no timezone drift). A project's "today" follows the PROJECT's time zone.
export type Preset = 'today' | 'yesterday' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth' | 'custom';
export const PRESET_LABEL: Record<Preset, string> = { today: 'Today', yesterday: 'Yesterday', last7: 'Last 7 days', last30: 'Last 30 days', thisMonth: 'This month', lastMonth: 'Last month', custom: 'Custom range' };
const pad = (n: number) => String(n).padStart(2, '0');

/** Calendar date (YYYY-MM-DD) of an instant, in the given IANA time zone; without tz, in the runtime's local zone. */
export function localISO(d: Date, tz?: string): string {
  if (!tz) return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
/** True if the runtime knows this time zone. */
export const isValidTimeZone = (tz: string) => { try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return true; } catch { return false; } };

const utc = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const fromUtc = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => fromUtc(utc(s) + n * 86400000);
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / 86400000) + 1;

export function presetRange(p: Exclude<Preset, 'custom'>, now: Date, tz?: string): { from: string; to: string } {
  const today = localISO(now, tz);
  const firstOfMonth = `${today.slice(0, 7)}-01`;
  switch (p) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const d = addDays(today, -1); return { from: d, to: d }; }
    case 'last7': return { from: addDays(today, -6), to: today };
    case 'last30': return { from: addDays(today, -29), to: today };
    case 'thisMonth': return { from: firstOfMonth, to: today };
    case 'lastMonth': { const lastDay = addDays(firstOfMonth, -1); return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay }; }
  }
}
/** The last `count` calendar months ending with the month of `today` (current month runs to today). Newest first. */
export function monthRanges(today: string, count: number): { label: string; from: string; to: string }[] {
  const out: { label: string; from: string; to: string }[] = [];
  let first = `${today.slice(0, 7)}-01`, end = today;
  for (let i = 0; i < count; i++) {
    out.push({ label: first.slice(0, 7), from: first, to: end });
    end = addDays(first, -1); first = `${end.slice(0, 7)}-01`;
  }
  return out;
}
/** Every date from..to inclusive. Returns [] for an invalid or reversed range; capped to avoid runaway charts. */
export function eachDate(from: string, to: string, cap = 400): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return [];
  const n = Math.min(daysBetween(from, to), cap);
  return Array.from({ length: n }, (_, i) => addDays(from, i));
}
