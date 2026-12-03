// Pure mapping from Meta Marketing API objects to Andaza rows. Nothing here invents data: a figure Meta does not report is 0, never an estimate.
export interface MappedCampaign { external_id: string; name: string; objective: string | null; status: 'active' | 'paused' | 'completed'; budget_type: 'ABO' | 'CBO'; daily_budget: null; start_date: string | null }
export interface MappedInsight {
  campaign_external_id: string; campaign_name: string; date: string; spend: number; impressions: number; reach: number; link_clicks: number;
  landing_page_views: number; add_to_carts: number; initiate_checkouts: number; purchases: number; attributed_value: number;
}
type Action = { action_type?: unknown; value?: unknown };

const num = (v: unknown): number => { const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN; return Number.isFinite(n) && n > 0 ? n : 0; };
const int = (v: unknown) => Math.round(num(v));
const cents = (v: unknown) => Math.round(num(v) * 100) / 100;

/**
 * Meta reports the same conversion under several action types (for example omni_purchase, purchase and offsite_conversion.fb_pixel_purchase).
 * Adding them would count one sale up to three times, so the FIRST type in priority order that is present is used, and no other.
 */
export function pickAction(list: unknown, priority: string[]): number {
  if (!Array.isArray(list)) return 0;
  const by = new Map<string, number>();
  for (const a of list as Action[]) if (a && typeof a.action_type === 'string') by.set(a.action_type, (by.get(a.action_type) ?? 0) + num(a.value));
  for (const t of priority) if (by.has(t)) return by.get(t)!;
  return 0;
}
export const PURCHASE = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
export const ADD_TO_CART = ['omni_add_to_cart', 'add_to_cart', 'offsite_conversion.fb_pixel_add_to_cart'];
export const CHECKOUT = ['omni_initiated_checkout', 'initiate_checkout', 'offsite_conversion.fb_pixel_initiate_checkout'];
export const LANDING_PAGE_VIEW = ['landing_page_view'];

export function mapInsight(raw: unknown): MappedInsight | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const id = typeof r.campaign_id === 'string' ? r.campaign_id : typeof r.campaign_id === 'number' ? String(r.campaign_id) : '';
  const date = typeof r.date_start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date_start) ? r.date_start : '';
  if (!/^\d{1,30}$/.test(id) || !date) return null;
  return {
    campaign_external_id: id, campaign_name: typeof r.campaign_name === 'string' ? r.campaign_name.slice(0, 300) : '', date,
    spend: cents(r.spend), impressions: int(r.impressions), reach: int(r.reach), link_clicks: int(r.inline_link_clicks),
    landing_page_views: Math.round(pickAction(r.actions, LANDING_PAGE_VIEW)), add_to_carts: Math.round(pickAction(r.actions, ADD_TO_CART)),
    initiate_checkouts: Math.round(pickAction(r.actions, CHECKOUT)), purchases: Math.round(pickAction(r.actions, PURCHASE)),
    attributed_value: cents(pickAction(r.action_values, PURCHASE)),
  };
}

const STATUS: Record<string, MappedCampaign['status']> = {
  ACTIVE: 'active', IN_PROCESS: 'active', PENDING_REVIEW: 'active', WITH_ISSUES: 'active',
  ARCHIVED: 'completed', DELETED: 'completed',
};
export function mapCampaign(raw: unknown): MappedCampaign | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const id = typeof r.id === 'string' ? r.id : typeof r.id === 'number' ? String(r.id) : '';
  if (!/^\d{1,30}$/.test(id)) return null;
  const st = String(r.effective_status ?? r.status ?? '').toUpperCase();
  const start = typeof r.start_time === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.start_time) ? r.start_time.slice(0, 10) : null;
  return {
    external_id: id, name: (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : `Meta campaign ${id}`).slice(0, 300),
    objective: typeof r.objective === 'string' && r.objective ? r.objective.slice(0, 80) : null,
    status: STATUS[st] ?? 'paused',
    budget_type: num(r.daily_budget) > 0 || num(r.lifetime_budget) > 0 ? 'CBO' : 'ABO',     // a budget on the campaign itself = campaign budget optimisation
    daily_budget: null,                                                                     // Meta reports budgets in the currency's minor unit; not imported rather than risk a wrong figure
    start_date: start,
  };
}

// ---------- dates (all plain YYYY-MM-DD strings, no time zone arithmetic on Dates) ----------
export function dateInZone(now: Date, tz: string): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now); }
  catch { return now.toISOString().slice(0, 10); }
}
export function addDays(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}
/** Inclusive window of `days` days ending today in the ad account's time zone (Meta reports days in that zone). */
export const windowFor = (today: string, days: number) => ({ since: addDays(today, -(days - 1)), until: today });

/**
 * Converts an insight row from the ad account's currency into the project's currency at a rate the user chose (1 account unit = `rate` project units).
 * Only the two money fields change; counts are untouched. rate 1 returns the row as is.
 */
export function convertInsight(m: MappedInsight, rate: number): MappedInsight {
  if (rate === 1) return m;
  const r2 = (n: number) => Math.round(n * rate * 100) / 100;
  return { ...m, spend: r2(m.spend), attributed_value: r2(m.attributed_value) };
}
