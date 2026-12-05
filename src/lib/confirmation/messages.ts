// The wording sent after a customer answers, and the tracking message. Pure: text in, text out.
export const DEFAULT_THANKS_YES = 'Shukriya! Aap ka order {order_id} confirm ho gaya hai. Hum jald hi isay dispatch kar denge.';
export const DEFAULT_THANKS_NO = 'Theek hai, aap ka order {order_id} cancel kar diya gaya hai. Dobara order karna ho to hum hazir hain.';
export const DEFAULT_TRACKING = 'Assalam o Alaikum {name}! Aap ka order {order_id} {courier} ko hand over kar diya gaya hai.\nTracking ID: {tracking_id}\nExpected delivery: {delivery_date}\nShukriya, {store} se shopping karne ka!';
export const COURIERS = ['TCS', 'Leopards', 'M&P', 'PostEx', 'Trax', 'BlueEx', 'Call Courier', 'Pakistan Post', 'Other'] as const;
export const VARS = ['name', 'order_id', 'courier', 'tracking_id', 'delivery_date', 'store'] as const;
export type MsgVars = Partial<Record<(typeof VARS)[number], string>>;

/** Replaces {name}-style placeholders. Unknown placeholders are left as typed so a typo stays visible instead of vanishing. */
export function renderMessage(text: string, v: MsgVars): string {
  return text.replace(/\{([a-z_]+)\}/g, (m, k: string) => ((VARS as readonly string[]).includes(k) && v[k as keyof MsgVars] !== undefined ? String(v[k as keyof MsgVars]) : m)).trim();
}
/** Placeholders in the text that Andaza does not know. Saving is refused while there are any. */
export function unknownVars(text: string): string[] { return [...new Set([...text.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]).filter((k) => !(VARS as readonly string[]).includes(k)))]; }

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12-09" -> "Wed, 9 Dec". Works on the calendar date itself, so the time zone cannot shift it. */
export function formatEta(iso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso); if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
export function addDaysIso(fromIso: string, days: number): string { const d = new Date(fromIso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
export const TRACKING_ID = /^[A-Za-z0-9][A-Za-z0-9 -]{3,38}[A-Za-z0-9]$/;
