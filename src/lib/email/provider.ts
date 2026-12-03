// Email provider adapter. Resend first; another provider (Amazon SES, ...) only needs to implement EmailProvider.
import { createHash } from 'node:crypto';

export interface OutMessage { id: string; from: string; to: string; replyTo?: string; subject: string; html: string; text: string; headers?: Record<string, string> }
export interface SendResult { ok: boolean; providerId?: string; error?: string; retry?: boolean; authFailed?: boolean }
export interface VerifyResult { ok: boolean; domainStatus: 'verified' | 'pending' | 'failed' | 'not_found' | 'unknown'; detail: string; busy?: boolean }
export interface EmailProvider { send(messages: OutMessage[]): Promise<SendResult[]>; verify(fromEmail: string): Promise<VerifyResult> }
type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

const BASE = 'https://api.resend.com';
const safeName = (s: string) => s.replace(/["<>\r\n\\]/g, '').trim();
export const fromHeader = (name: string | null | undefined, email: string) => (name && safeName(name) ? `${safeName(name)} <${email}>` : email);

export function resendProvider(apiKey: string, fetchFn: FetchFn = fetch as unknown as FetchFn): EmailProvider {
  const call = async (path: string, init: { method: string; body?: unknown; key?: string }) => {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20_000);
    try {
      const r = await fetchFn(BASE + path, { method: init.method, signal: ctl.signal, body: init.body === undefined ? undefined : JSON.stringify(init.body),
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...(init.key ? { 'idempotency-key': init.key } : {}) } });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, json: j as Record<string, unknown> };
    } catch { return { status: 0, json: {} as Record<string, unknown> }; } finally { clearTimeout(timer); }
  };
  const payload = (m: OutMessage) => ({ from: m.from, to: [m.to], subject: m.subject, html: m.html, text: m.text, ...(m.replyTo ? { reply_to: m.replyTo } : {}), ...(m.headers ? { headers: m.headers } : {}) });
  const fail = (status: number, j: Record<string, unknown>): SendResult => {
    const msg = String(j.message ?? '').slice(0, 200);
    if (status === 401 || status === 403) return { ok: false, authFailed: true, error: 'The email provider rejected the API key or sender. Check Email settings.' };
    if (status === 429 || status >= 500 || status === 0) return { ok: false, retry: true, error: status === 0 ? 'The email provider could not be reached' : `Email provider busy (${status})` };
    return { ok: false, error: msg || `The email provider refused the message (${status})` };
  };
  const one = async (m: OutMessage): Promise<SendResult> => { const r = await call('/emails', { method: 'POST', body: payload(m), key: `andaza-${m.id}` }); return r.status === 200 && typeof r.json.id === 'string' ? { ok: true, providerId: r.json.id } : fail(r.status, r.json); };

  return {
    async send(messages) {
      if (messages.length === 0) return [];
      if (messages.length === 1) return [await one(messages[0])];
      const key = 'andaza-b-' + createHash('sha256').update(messages.map((m) => m.id).sort().join(',')).digest('hex').slice(0, 40);
      const r = await call('/emails/batch', { method: 'POST', body: messages.map(payload), key });
      const data = r.json.data as { id?: string }[] | undefined;
      if (r.status === 200 && Array.isArray(data) && data.length === messages.length) return data.map((d) => (typeof d?.id === 'string' ? { ok: true, providerId: d.id } : { ok: false, retry: true, error: 'No id returned' }));
      if (r.status >= 400 && r.status < 500 && r.status !== 401 && r.status !== 403 && r.status !== 429) { const out: SendResult[] = []; for (const m of messages) out.push(await one(m)); return out; }   // one bad address must not block the others
      const f = fail(r.status, r.json);
      return messages.map(() => ({ ...f }));
    },
    async verify(fromEmail) {
      const domain = fromEmail.split('@')[1]?.toLowerCase() ?? '';
      const r = await call('/domains', { method: 'GET' });
      if (r.status === 0) return { ok: false, domainStatus: 'unknown', detail: 'Could not reach Resend. Try again.', busy: true };
      if (r.status === 429) return { ok: false, domainStatus: 'unknown', detail: 'Resend is busy. Try again in a minute.', busy: true };
      if (r.status === 401 && r.json.name === 'restricted_api_key') return { ok: true, domainStatus: 'unknown', detail: 'This key can only send email, so the domain status cannot be checked here. Sending will show if the domain is not verified.' };
      if (r.status === 401 || r.status === 403) return { ok: false, domainStatus: 'unknown', detail: 'Resend rejected this API key.' };
      if (r.status !== 200) return { ok: false, domainStatus: 'unknown', detail: `Resend answered with an error (${r.status}).` };
      const list = (r.json.data as { name?: string; status?: string }[] | undefined) ?? [];
      const d = list.find((x) => x.name && (domain === x.name.toLowerCase() || domain.endsWith('.' + x.name.toLowerCase())));
      if (!d) return { ok: true, domainStatus: 'not_found', detail: `${domain} is not added in Resend yet. Add and verify it there before sending.` };
      const st = String(d.status ?? '').toLowerCase();
      return st === 'verified' ? { ok: true, domainStatus: 'verified', detail: 'Domain verified.' } : { ok: true, domainStatus: st === 'failed' ? 'failed' : 'pending', detail: `The domain ${d.name} is "${st || 'pending'}" in Resend. Finish its DNS records there before sending.` };
    },
  };
}
