// Pure helpers shared by the server (reminder text) and the settings screen (preview and sensible defaults). No server code here.
/** The exact moment a prize ends, in the shop's time zone: "9 Dec, 6:40 PM". Customers must know the time, not just the day. */
export const fmtDate = (iso: string | null, tz: string): string => {
  if (!iso) return '';
  try { return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(new Date(iso)).replace(/\s?([ap])m$/i, (_m, x: string) => ` ${x.toUpperCase()}M`); } catch { return ''; }
};

export const SPIN_VARS = ['customer_name', 'prize', 'coupon_code', 'expires', 'shop_url', 'store_name'] as const;
const names = (b: string) => [...b.matchAll(/\{\{(\d+)\}\}/g)].map((m) => ({ n: Number(m[1]), at: m.index ?? 0, len: m[0].length }));

/** Picks the value each {{n}} of a template most likely wants, from the words around it ("... tak hai", "code", "valid until"). The owner can still change every one. */
export function guessParams(body: string, count: number): string[] {
  const out: string[] = Array.from({ length: count }, () => '');
  const used = new Set<string>();
  for (const v of names(body)) {
    if (v.n < 1 || v.n > count) continue;
    const before = body.slice(Math.max(0, v.at - 28), v.at).toLowerCase(), after = body.slice(v.at + v.len, v.at + v.len + 18).toLowerCase();
    let pick = '';
    if (/^\s*(tak|until|tk|ke andar|se pehle|baad)\b/.test(after) || /(valid|expires?|until|ends?|khatam|mutabiq|tak)\s*[:\-]?\s*$/.test(before)) pick = 'expires';
    else if (/(code|coupon|promo)\s*[:\-]?\s*$/.test(before)) pick = 'coupon_code';
    else if (/["“”']\s*$/.test(before) || /^\s*["“”']/.test(after) || /(jeet|won|prize|gift|offer)\w*\s*[:\-]?\s*$/.test(before)) pick = 'prize';
    else if (v.n === 1 || /(assalam|salam|hi|hello|dear)[^{]*$/.test(before)) pick = 'customer_name';
    if (pick && !used.has(pick)) { out[v.n - 1] = `{{${pick}}}`; used.add(pick); }
  }
  const order = ['customer_name', 'prize', 'coupon_code', 'expires'];
  for (let i = 0; i < count; i++) if (!out[i]) { const next = order.find((x) => !used.has(x)); if (next) { out[i] = `{{${next}}}`; used.add(next); } }
  return out;
}

/** The message as the customer will read it, with sample values. */
export function previewBody(body: string, params: string[], sample: Record<string, string>): string {
  return body.replace(/\{\{(\d+)\}\}/g, (_m, n: string) => { const p = (params[Number(n) - 1] ?? '').trim(); return p.replace(/\{\{([a-z_]+)\}\}/g, (_x, k: string) => sample[k] ?? `{{${k}}}`) || '…'; });
}

const WA_FAIL: [RegExp, string][] = [
  [/131049/, 'WhatsApp did not deliver this promotional message to protect people from too many offers. Meta decides this per person; it is not charged. Try again later with Reset, or reach them another way.'],
  [/131026|131021|131000/, 'This number could not receive the message. It may not be on WhatsApp, or it has not accepted the latest WhatsApp terms.'],
  [/131047|131051/, 'The 24-hour window is closed, so only an approved template could be sent.'],
  [/131048|131056|130429|80007/, 'WhatsApp is limiting how fast messages can be sent. Try again later with Reset.'],
  [/132000|132001|132005|132007|132012|132015|132016/, 'The template did not fit the values sent. Check the template and its variables in Spin and win settings.'],
  [/190|463|467|\b401\b/, 'The WhatsApp access token was refused. Open WhatsApp settings and press Save and check.'],
];
/** A plain-language reason for a failed WhatsApp message, from its error text or code. Unknown errors are shown as WhatsApp reported them. */
export function explainWaFailure(error: string | null, code?: string | null): string {
  const t = `${code ?? ''} ${error ?? ''}`;
  for (const [re, msg] of WA_FAIL) if (re.test(t)) return msg;
  return (error ?? '').trim() || 'WhatsApp could not deliver this message.';
}
