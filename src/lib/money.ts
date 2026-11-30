export const fmt = (n: number | null | undefined, cur = 'PKR') =>
  n === null || n === undefined || !Number.isFinite(n) ? '—'
    : new Intl.NumberFormat('en-PK', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
export const fmtX = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n.toFixed(2)}x`);
export const fmtPct = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n.toFixed(2)}%`);
export const fmtNum = (n: number | null | undefined, d = 2) => (n === null || n === undefined || !Number.isFinite(n) ? '—' : n.toFixed(d));
/** Parse a user-typed number; null if blank or invalid. */
export const num = (s: string): number | null => { const t = s.trim(); if (t === '') return null; const v = Number(t); return Number.isFinite(v) ? v : null; };
