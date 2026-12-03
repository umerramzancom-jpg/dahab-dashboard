// Customer segments. A segment is a rule set evaluated against live customer facts, so it is always current: nothing is stored per member.
// Default segments are fixed, documented rules; custom segments are saved AND / OR rule sets. Pure functions, tested in tests/crm.test.ts.
import { addDays } from '../dates.ts';
import { customerMetrics, type CustomerMetrics } from './metrics.ts';
import { isSale, type Order, type ProfitOptions } from '../orders.ts';

export interface CustomerFacts {
  id: string; archived: boolean; totalOrders: number; successfulOrders: number; totalSpend: number; totalProfit: number; aov: number | null; refundCount: number;
  daysSinceLastOrder: number | null; lastOrderDate: string | null; firstOrderDate: string | null; firstOrderDaysAgo: number | null; city: string; products: string[]; statuses: string[];
  acquisition: string | null; abandoned: boolean; emailConsent: string; whatsappConsent: string; tags: string[];
}
export interface FactSource { id: string; deleted_at: string | null; city: string | null; acquisition_source: string | null; email_marketing_consent: string; whatsapp_marketing_consent: string; tags: string[] }

export function factsFor(c: FactSource, orders: Order[], opt: ProfitOptions, today: string, m?: CustomerMetrics, abandoned = false): CustomerFacts {
  const x = m ?? customerMetrics(orders, opt, today);
  const first = orders.map((o) => o.order_date).sort()[0] ?? null;
  return {
    id: c.id, archived: !!c.deleted_at, totalOrders: x.totalOrders, successfulOrders: x.successfulOrders, totalSpend: x.netRevenue, totalProfit: x.profit, aov: x.aov, refundCount: x.refundedOrders,
    daysSinceLastOrder: x.daysSinceLastOrder, lastOrderDate: x.lastOrderDate, firstOrderDate: first, firstOrderDaysAgo: first ? Math.max(0, Math.round((Date.parse(today) - Date.parse(first)) / 86400000)) : null,
    city: (c.city ?? '').trim().toLowerCase(), products: [...new Set(orders.filter(isSale).flatMap((o) => o.items.map((i) => i.product_name.trim().toLowerCase())))],
    statuses: [...new Set(orders.map((o) => o.status))], acquisition: c.acquisition_source?.trim().toLowerCase() || null, abandoned,
    emailConsent: c.email_marketing_consent, whatsappConsent: c.whatsapp_marketing_consent, tags: c.tags.map((t) => t.toLowerCase()),
  };
}

// ---------- rule definitions (what the builder offers, and what is accepted)
export type Op = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'is' | 'is_not' | 'contains' | 'has' | 'not_has' | 'before' | 'after';
export interface Rule { field: string; op: Op; value: string | number }
export interface SegmentDef { match: 'all' | 'any'; rules: Rule[] }
type Kind = 'number' | 'money' | 'text' | 'set' | 'date' | 'choice';
export const FIELDS: Record<string, { label: string; kind: Kind; choices?: { value: string; label: string }[]; note?: string }> = {
  total_orders: { label: 'Total orders (all)', kind: 'number' }, successful_orders: { label: 'Successful orders', kind: 'number' }, total_spend: { label: 'Total spending (net)', kind: 'money' },
  total_profit: { label: 'Total profit', kind: 'money' }, aov: { label: 'Average order value', kind: 'money' }, refund_count: { label: 'Orders with a refund', kind: 'number' },
  days_since_last_order: { label: 'Days since last order', kind: 'number' }, last_order_date: { label: 'Last order date', kind: 'date' }, first_order_date: { label: 'First order date', kind: 'date' },
  city: { label: 'City', kind: 'text' }, purchased_product: { label: 'Purchased product', kind: 'set', note: 'Product name (successful orders only)' },
  order_status: { label: 'Has an order with status', kind: 'choice', choices: ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled', 'returned', 'rto'].map((v) => ({ value: v, label: v })) },
  acquisition_channel: { label: 'Acquisition channel', kind: 'text', note: 'Source of the first tracked visit, e.g. facebook, google.com, direct' },
  email_consent: { label: 'Email marketing', kind: 'choice', choices: [{ value: 'subscribed', label: 'Subscribed' }, { value: 'unsubscribed', label: 'Unsubscribed' }, { value: 'unknown', label: 'Not asked' }] },
  whatsapp_consent: { label: 'WhatsApp marketing', kind: 'choice', choices: [{ value: 'subscribed', label: 'Subscribed' }, { value: 'unsubscribed', label: 'Unsubscribed' }, { value: 'unknown', label: 'Not asked' }] },
  tag: { label: 'Tag', kind: 'set' },
};
const OPS: Record<Kind, Op[]> = { number: ['gt', 'gte', 'lt', 'lte', 'eq'], money: ['gt', 'gte', 'lt', 'lte', 'eq'], text: ['is', 'is_not', 'contains'], set: ['has', 'not_has'], date: ['before', 'after'], choice: ['is', 'is_not', 'has'] };
export const opsFor = (field: string): Op[] => { const f = FIELDS[field]; return f ? (f.kind === 'choice' ? ['is', 'is_not'] : OPS[f.kind]) : []; };
export const OP_LABEL: Record<Op, string> = { gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', eq: 'equals', is: 'is', is_not: 'is not', contains: 'contains', has: 'includes', not_has: 'does not include', before: 'is before', after: 'is after' };

/** Returns an error message, or null when the definition is valid. */
export function validateSegment(d: unknown): string | null {
  if (!d || typeof d !== 'object') return 'Invalid segment.';
  const { match, rules } = d as SegmentDef;
  if (match !== 'all' && match !== 'any') return 'Choose whether customers must match all rules or any rule.';
  if (!Array.isArray(rules) || rules.length < 1) return 'Add at least one rule.';
  if (rules.length > 20) return 'A segment can have at most 20 rules.';
  for (const [i, r] of rules.entries()) {
    const f = FIELDS[r?.field]; const n = i + 1;
    if (!f) return `Rule ${n}: choose a field.`;
    if (!opsFor(r.field).includes(r.op)) return `Rule ${n}: that comparison does not work with ${f.label.toLowerCase()}.`;
    if (f.kind === 'number' || f.kind === 'money') { const v = Number(r.value); if (r.value === '' || !Number.isFinite(v) || v < -1e12 || v > 1e12) return `Rule ${n}: enter a number.`; }
    else if (f.kind === 'date') { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.value)) || Number.isNaN(Date.parse(String(r.value)))) return `Rule ${n}: choose a date.`; }
    else if (f.kind === 'choice') { if (!f.choices?.some((c) => c.value === r.value)) return `Rule ${n}: choose a value.`; }
    else if (!String(r.value ?? '').trim() || String(r.value).length > 80) return `Rule ${n}: enter a value (up to 80 characters).`;
  }
  return null;
}

function test(r: Rule, c: CustomerFacts): boolean {
  const f = FIELDS[r.field]; if (!f) return false;
  const v = r.value, s = String(v).trim().toLowerCase();
  const cmpNum = (a: number | null) => { if (a === null) return false; const b = Number(v); return r.op === 'gt' ? a > b : r.op === 'gte' ? a >= b : r.op === 'lt' ? a < b : r.op === 'lte' ? a <= b : a === b; };
  const cmpDate = (a: string | null) => (a === null ? false : r.op === 'before' ? a < String(v) : a > String(v));
  const text = (a: string | null) => (r.op === 'is' ? a === s : r.op === 'is_not' ? a !== s : a !== null && a.includes(s));
  const set = (a: string[]) => (r.op === 'not_has' ? !a.some((x) => x.includes(s)) : a.some((x) => x.includes(s)));
  switch (r.field) {
    case 'total_orders': return cmpNum(c.totalOrders); case 'successful_orders': return cmpNum(c.successfulOrders); case 'total_spend': return cmpNum(c.totalSpend);
    case 'total_profit': return c.successfulOrders ? cmpNum(c.totalProfit) : false; case 'aov': return cmpNum(c.aov); case 'refund_count': return cmpNum(c.refundCount);
    case 'days_since_last_order': return cmpNum(c.daysSinceLastOrder); case 'last_order_date': return cmpDate(c.lastOrderDate); case 'first_order_date': return cmpDate(c.firstOrderDate);
    case 'city': return text(c.city || null); case 'acquisition_channel': return text(c.acquisition);
    case 'purchased_product': return set(c.products); case 'tag': return set(c.tags);
    case 'order_status': return r.op === 'is' ? c.statuses.includes(s) : !c.statuses.includes(s);
    case 'email_consent': return r.op === 'is' ? c.emailConsent === s : c.emailConsent !== s;
    case 'whatsapp_consent': return r.op === 'is' ? c.whatsappConsent === s : c.whatsappConsent !== s;
    default: return false;
  }
}
export const matches = (d: SegmentDef, c: CustomerFacts) => (d.match === 'all' ? d.rules.every((r) => test(r, c)) : d.rules.some((r) => test(r, c)));

// ---------- default segments
export const NEW_DAYS = 30, INACTIVE_DAYS = 90, AT_RISK_FROM = 90, LOST_DAYS = 180;
export interface DefaultSegment { key: string; name: string; rule: string; available: boolean; unavailableReason?: string }
export const DEFAULT_SEGMENTS: DefaultSegment[] = [
  { key: 'all', name: 'All customers', rule: 'Everyone who is not archived', available: true },
  { key: 'new', name: 'New customers', rule: `First order in the last ${NEW_DAYS} days`, available: true },
  { key: 'first_time', name: 'First-time buyers', rule: 'Exactly one successful order', available: true },
  { key: 'returning', name: 'Returning customers', rule: 'Two or more successful orders', available: true },
  { key: 'vip', name: 'VIP customers', rule: 'Two or more successful orders and in the top 10% of buyers by net revenue', available: true },
  { key: 'high_value', name: 'High-value customers', rule: 'In the top 20% of buyers by net revenue', available: true },
  { key: 'at_risk', name: 'At-risk customers', rule: `Repeat buyers whose last order was ${AT_RISK_FROM + 1} to ${LOST_DAYS} days ago`, available: true },
  { key: 'inactive', name: 'Inactive customers', rule: `Bought before, but no successful order in the last ${INACTIVE_DAYS} days`, available: true },
  { key: 'lost', name: 'Lost customers', rule: `No successful order for more than ${LOST_DAYS} days`, available: true },
  { key: 'refunds', name: 'Customers with refunds', rule: 'At least one order with a refund', available: true },
  { key: 'abandoned_cart', name: 'Customers with abandoned carts', rule: 'Started checkout in the last 30 days and has not bought since', available: false, unavailableReason: 'Needs website tracking: set it up under Customers, Tracking' },
];
const topCut = (values: number[], share: number) => { if (values.length === 0) return Infinity; const s = [...values].sort((a, b) => b - a); return s[Math.max(0, Math.ceil(values.length * share) - 1)]; };

/** Members of every default segment, by segment key. Archived customers are in no segment. */
export function defaultMembers(facts: CustomerFacts[]): Map<string, Set<string>> {
  const live = facts.filter((f) => !f.archived), buyers = live.filter((f) => f.successfulOrders > 0 && f.totalSpend > 0);
  const vipCut = topCut(buyers.map((b) => b.totalSpend), 0.1), hiCut = topCut(buyers.map((b) => b.totalSpend), 0.2);
  const rule: Record<string, (f: CustomerFacts) => boolean> = {
    all: () => true,
    new: (f) => f.firstOrderDaysAgo !== null && f.firstOrderDaysAgo <= NEW_DAYS,
    first_time: (f) => f.successfulOrders === 1,
    returning: (f) => f.successfulOrders >= 2,
    vip: (f) => f.successfulOrders >= 2 && f.totalSpend >= vipCut,
    high_value: (f) => f.successfulOrders > 0 && f.totalSpend > 0 && f.totalSpend >= hiCut,
    at_risk: (f) => f.successfulOrders >= 2 && f.daysSinceLastOrder !== null && f.daysSinceLastOrder > AT_RISK_FROM && f.daysSinceLastOrder <= LOST_DAYS,
    inactive: (f) => f.successfulOrders >= 1 && f.daysSinceLastOrder !== null && f.daysSinceLastOrder > INACTIVE_DAYS,
    lost: (f) => f.successfulOrders >= 1 && f.daysSinceLastOrder !== null && f.daysSinceLastOrder > LOST_DAYS,
    refunds: (f) => f.refundCount > 0,
    abandoned_cart: (f) => f.abandoned,
  };
  const out = new Map<string, Set<string>>();
  for (const [k, fn] of Object.entries(rule)) out.set(k, new Set(live.filter(fn).map((f) => f.id)));
  return out;
}
export const customMembers = (d: SegmentDef, facts: CustomerFacts[]) => new Set(facts.filter((f) => !f.archived && matches(d, f)).map((f) => f.id));
export { addDays };
