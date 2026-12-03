import type { CostBasis, CostLine } from './calc';

export const COST_DEFS = [
  { key: 'sourcing', label: 'Product sourcing cost', hint: 'What you pay per unit to buy or make it.' },
  { key: 'packaging', label: 'Packaging cost', hint: 'Box, pouch, tape, per order.' },
  { key: 'insert', label: 'Flyer / insert cost', hint: 'Thank-you card or flyer per order.' },
  { key: 'delivery', label: 'Forward delivery charges', hint: 'Courier fee you pay to deliver. Enter once; do not repeat it under other lines.' },
  { key: 'cod_fee', label: 'Payment collection (COD) charges', hint: 'Courier COD handling fee. Skip if already included in delivery above.' },
  { key: 'gateway_fee', label: 'Payment gateway charges', hint: 'Card / wallet processing fee, usually a % of revenue.' },
  { key: 'refund_provision', label: 'Expected return / refund provision', hint: 'Expected cost per successful order, e.g. refund rate x price.' },
  { key: 'rto', label: 'Return-to-origin (RTO) costs', hint: 'Expected per-order cost, e.g. RTO rate x (delivery + return shipping). Do not also add the same shipping elsewhere.' },
  { key: 'return_shipping', label: 'Return shipping costs', hint: 'Expected per-order cost of customer returns.' },
  { key: 'rent', label: 'Rent / storage allocation', hint: 'Monthly rent divided by monthly orders.' },
  { key: 'utilities', label: 'Utility allocation', hint: 'Monthly utilities divided by monthly orders.' },
  { key: 'other', label: 'Other costs', hint: 'Anything else per order. Used for both product-specific and operating extras: enter each expense once.' },
] as const;

export type CostKey = (typeof COST_DEFS)[number]['key'];
export const ALL_KEYS: CostKey[] = COST_DEFS.map((d) => d.key);
export const PRODUCT_KEYS: CostKey[] = ['sourcing', 'packaging', 'insert', 'other'];
export const BASIS_LABEL: Record<CostBasis, string> = {
  fixed: 'Fixed amount',
  pct_selling_price: '% of selling price',
  pct_order_revenue: '% of order revenue (after discount)',
};

export interface CostEntry { basis: CostBasis; value: string }
export type CostState = Partial<Record<CostKey, CostEntry>>;
export interface CostRow { cost_key: string; basis: CostBasis; value: number; mode?: 'custom' | 'exclude' }

export function rowsToState(rows: CostRow[], keys: readonly CostKey[]): CostState {
  const out: CostState = {};
  for (const r of rows) if ((keys as readonly string[]).includes(r.cost_key)) out[r.cost_key as CostKey] = { basis: r.basis, value: String(r.value) };
  return out;
}

/** Blank value = line not included. Returns validated lines plus per-key errors. */
export function stateToLines(state: CostState, keys: readonly CostKey[]) {
  const lines: CostLine[] = [];
  const errors: Partial<Record<CostKey, string>> = {};
  for (const key of keys) {
    const e = state[key];
    if (!e || e.value.trim() === '') continue;
    const v = Number(e.value);
    if (!Number.isFinite(v) || v < 0) errors[key] = 'Enter a number of 0 or more';
    else if (e.basis !== 'fixed' && v > 100) errors[key] = 'A percentage cannot exceed 100';
    else lines.push({ key, basis: e.basis, value: v });
  }
  return { lines, errors };
}

export const rowsToLines = (rows: CostRow[]): CostLine[] =>
  rows.map((r) => ({ key: r.cost_key, basis: r.basis, value: Number(r.value) }));
