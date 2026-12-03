// Global store costs: one setting per cost at project level, inherited by every product unless overridden.
// Pure functions, no I/O. Full precision internally; round only for display / when snapshotting an order.
import { unitEconomics, safeDiv, round2, type CostBasis, type CostLine, type UnitEconomics } from './calc.ts';

export type Allocation = 'per_order' | 'per_item';
export type PctBasis = 'order_revenue' | 'selling_price';

export interface GlobalCost {
  key: string;                // 'packaging' | 'cod_fee' | 'refund_provision' | 'extra_<slug>'
  label: string;
  enabled: boolean;
  fixed: number;              // charged per order or per item, see `allocation`
  pct: number;                // 0..100, taken from `pctBasis`
  pctBasis: PctBasis;
  allocation: Allocation;
}

export const GLOBAL_DEFS = [
  { key: 'packaging', label: 'Packaging cost', hint: 'Box, pouch, tape. Charged once per order by default, so a 3-item order pays for one box, not three.', allocation: 'per_order' as Allocation },
  { key: 'cod_fee', label: 'Payment collection / COD charges', hint: 'Fixed fee, a percentage of the collected amount, or both. Applies to delivered cash-on-delivery orders.', allocation: 'per_order' as Allocation },
  { key: 'refund_provision', label: 'Expected return / refund provision', hint: 'An expected-cost allowance per successful order: a percentage of revenue plus an optional fixed handling cost. Dropped for an order once its real refund or return is known.', allocation: 'per_order' as Allocation },
] as const;
export const GLOBAL_KEYS: string[] = GLOBAL_DEFS.map((d) => d.key);
export const isGlobalKey = (k: string) => GLOBAL_KEYS.includes(k) || /^extra_[a-z0-9_]{1,40}$/.test(k);

export const defaultGlobal = (key: string): GlobalCost => {
  const d = GLOBAL_DEFS.find((x) => x.key === key);
  return { key, label: d?.label ?? key, enabled: false, fixed: 0, pct: 0, pctBasis: 'order_revenue', allocation: d?.allocation ?? 'per_order' };
};

/** A product's own row for a global cost key. No row at all = inherit the global default. */
export type Override = { mode: 'custom'; basis: CostBasis; value: number } | { mode: 'exclude' };
export interface OwnCostRow { cost_key: string; basis: CostBasis; value: number; mode?: 'custom' | 'exclude' }

export function validateGlobal(g: GlobalCost): string | null {
  if (!Number.isFinite(g.fixed) || g.fixed < 0) return 'Fixed amount must be 0 or more.';
  if (!Number.isFinite(g.pct) || g.pct < 0 || g.pct > 100) return 'Percentage must be between 0 and 100.';
  return null;
}

/** Amount of one global cost for a single-unit order at this price (used for per-product economics). */
export const globalAmountFor = (g: GlobalCost, price: number, discount = 0): number =>
  g.fixed + (g.pctBasis === 'selling_price' ? price : price - discount) * g.pct / 100;

export type CostSource = 'global' | 'custom' | 'excluded' | 'product';
export interface CostDetail { key: string; label: string; amount: number; source: CostSource }

/**
 * The costs that really apply to a product: its own rows, plus every ENABLED global cost it has not overridden.
 * Own row with mode 'exclude' removes that cost; any other own row replaces the global value. Disabled global = not applied.
 * Per-order costs (e.g. packaging) are shown as for a single-item order.
 */
export function effectiveCosts(price: number, own: OwnCostRow[], globals: GlobalCost[], discount = 0, labels: Record<string, string> = {}) {
  const lines: CostLine[] = [];
  const detail: CostDetail[] = [];
  const net = price - discount;
  const ownBy = new Map(own.map((r) => [r.cost_key, r]));
  for (const r of own) {
    if (r.mode === 'exclude') continue;
    const line: CostLine = { key: r.cost_key, basis: r.basis, value: Number(r.value) };
    lines.push(line);
    const amt = r.basis === 'fixed' ? line.value : (r.basis === 'pct_selling_price' ? price : net) * line.value / 100;
    detail.push({ key: r.cost_key, label: labels[r.cost_key] ?? r.cost_key, amount: amt, source: isGlobalKey(r.cost_key) && globals.some((g) => g.key === r.cost_key && g.enabled) ? 'custom' : 'product' });
  }
  for (const g of globals) {
    if (!g.enabled) continue;
    const row = ownBy.get(g.key);
    if (row) { if (row.mode === 'exclude') detail.push({ key: g.key, label: g.label, amount: 0, source: 'excluded' }); continue; }
    const amount = globalAmountFor(g, price, discount);
    if (amount > 0) { lines.push({ key: g.key, basis: 'fixed', value: amount }); detail.push({ key: g.key, label: g.label, amount, source: 'global' }); }
  }
  return { lines, detail };
}

// ---------- Targets, break-even and budget ----------
export interface Targets { profitPerOrder: number; marginPct: number | null; budgetLow: number; budgetHigh: number }
export const DEFAULT_TARGETS: Targets = { profitPerOrder: 0, marginPct: null, budgetLow: 2, budgetHigh: 3 };

/** The larger of "profit per order" and "margin % of net revenue" (the stricter one wins). 0 when neither is set. */
export const desiredProfit = (netRevenue: number, t: Targets) =>
  Math.max(t.profitPerOrder > 0 ? t.profitPerOrder : 0, t.marginPct && t.marginPct > 0 ? netRevenue * t.marginPct / 100 : 0);

export type Viability = 'profitable' | 'target_unreachable' | 'not_profitable';
export interface ProductEconomics extends UnitEconomics {
  totalVariableCost: number; profitBeforeAds: number; breakevenCpa: number | null; desiredProfit: number; targetCpa: number | null;
  targetRoas: number | null; budgetLow: number | null; budgetHigh: number | null; viability: Viability;
}
/** break-even CPA = profit before ads. target CPA = profit before ads - desired profit per order. Never divides by zero or a negative. */
export function productEconomics(price: number, lines: CostLine[], t: Targets, discount = 0): ProductEconomics {
  const u = unitEconomics(price, lines, discount);
  const want = desiredProfit(u.netRevenue, t);
  const target = u.contribution - want;
  const viability: Viability = !u.viable ? 'not_profitable' : target > 0 ? 'profitable' : 'target_unreachable';
  return {
    ...u, totalVariableCost: u.totalCosts, profitBeforeAds: u.contribution,
    breakevenCpa: u.viable ? u.contribution : null, desiredProfit: want,
    targetCpa: target > 0 ? target : null, targetRoas: target > 0 ? u.netRevenue / target : null,
    budgetLow: target > 0 ? target * t.budgetLow : null, budgetHigh: target > 0 ? target * t.budgetHigh : null, viability,
  };
}
export const VIABILITY_LABEL: Record<Viability, string> = { profitable: 'Profitable', target_unreachable: 'Below your profit target', not_profitable: 'Not Profitable' };

// ---------- Order-level snapshot of global costs ----------
export interface OrderLineIn { productId: string | null; quantity: number; unitPrice: number }
export interface OrderIn {
  status: string; paymentStatus: string; paymentMethod: string | null; discount: number; shipping: number; refundAmount: number; lines: OrderLineIn[];
}
export type OverrideMap = Map<string, Map<string, Override>>;   // productId -> costKey -> override

const PACKED = ['shipped', 'delivered', 'returned', 'rto'];
const isSale = (o: Pick<OrderIn, 'status' | 'paymentStatus'>) => o.status === 'delivered' && (o.paymentStatus === 'collected' || o.paymentStatus === 'partially_refunded');

/** When does each cost exist? Packaging and extras once the parcel is packed; COD fee on delivered COD orders; provision only on counted sales without a real refund. */
export function appliesToOrder(key: string, o: OrderIn): boolean {
  if (key === 'cod_fee') return o.status === 'delivered' && (o.paymentMethod ?? '').toLowerCase() === 'cod';
  if (key === 'refund_provision') return isSale(o) && !(o.refundAmount > 0);   // a real refund replaces the estimate: never both
  return PACKED.includes(o.status);
}

/**
 * Global costs for ONE order, ready to store as order_costs rows (source 'global').
 * - A per-order fixed amount is charged once however many lines the order has.
 * - Percentages use each line's net revenue (discount shared pro-rata); COD also includes shipping charged, since that is what the courier collects.
 * - A product override replaces the global value for that line; 'exclude' removes it. Per-product packaging is already inside the unit-cost snapshot, so it is never added again here.
 */
export function orderGlobalCosts(o: OrderIn, globals: GlobalCost[], overrides: OverrideMap = new Map()): { type: string; amount: number }[] {
  const gross = o.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  if (gross <= 0) return [];
  const out: { type: string; amount: number }[] = [];
  for (const g of globals) {
    if (!g.enabled || !appliesToOrder(g.key, o)) continue;
    let total = 0; let inheriting = 0;
    for (const l of o.lines) {
      const lineGross = l.quantity * l.unitPrice;
      const share = lineGross / gross;
      const lineNet = lineGross - o.discount * share;
      const ov = l.productId ? overrides.get(l.productId)?.get(g.key) : undefined;
      if (ov?.mode === 'exclude') continue;
      if (ov?.mode === 'custom') {
        if (g.key === 'packaging') continue;                       // already in the unit-cost snapshot
        total += ov.basis === 'fixed' ? ov.value * l.quantity : (ov.basis === 'pct_selling_price' ? lineGross : lineNet) * ov.value / 100;
        continue;
      }
      inheriting++;
      const base = g.pctBasis === 'selling_price' ? lineGross : lineNet + (g.key === 'cod_fee' ? o.shipping * share : 0);
      total += base * g.pct / 100;
      if (g.allocation === 'per_item') total += g.fixed * l.quantity;
    }
    if (g.allocation === 'per_order' && inheriting > 0) total += g.fixed;
    const amount = round2(total) ?? 0;
    if (amount > 0) out.push({ type: g.key, amount });
  }
  return out;
}

/** A flat integration default for a cost type steps aside whenever the matching global cost is enabled, so the same expense is never charged twice. */
export const withoutGlobalKeys = (defaults: { type: string; amount: number }[], globals: GlobalCost[]) =>
  defaults.filter((d) => !globals.some((g) => g.enabled && g.key === d.type));

export const safeRatio = safeDiv;
