// WhatsApp provider adapter. The official Meta WhatsApp Cloud API first; another provider (a Business Solution Provider) only needs to implement WaProvider.
// No unofficial WhatsApp Web automation is used anywhere.
export const GRAPH = 'https://graph.facebook.com/v21.0';
export interface WaOut { to: string; kind: 'template' | 'text'; template?: { name: string; language: string; params: string[]; buttonPayloads?: (string | null)[] }; text?: string }
export interface WaSendResult { ok: boolean; providerId?: string; error?: string; code?: string; retry?: boolean; authFailed?: boolean }
export interface WaVerify { ok: boolean; detail: string; displayPhone?: string; verifiedName?: string; quality?: string; busy?: boolean }
export interface MetaTemplate { id: string; name: string; language: string; category: string; status: string; rejected_reason?: string; parameter_format?: string; components: Record<string, unknown>[] }
export interface WaProvider {
  send(m: WaOut): Promise<WaSendResult>;
  verify(): Promise<WaVerify>;
  /** Tells Meta to deliver this account's replies and delivery statuses to the app's webhook. Without it the webhook settings alone deliver nothing. */
  subscribeApp?(): Promise<{ ok: boolean; error?: string }>;
  listTemplates(): Promise<{ ok: true; templates: MetaTemplate[] } | { ok: false; error: string; busy?: boolean }>;
}
type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;
export interface MetaCreds { accessToken: string; phoneNumberId: string; wabaId: string }

// Errors that mean "this exact message will not work, do not retry": no WhatsApp account, outside the 24-hour window, policy blocks, template problems.
const NO_RETRY = new Set(['131026', '131047', '131049', '131050', '131051', '131052', '131053', '131008', '131009', '132000', '132001', '132005', '132007', '132012', '132015', '132016', '133010', '130472']);
const RATE = new Set(['4', '17', '32', '613', '80007', '130429', '131048', '131056']);

export function metaProvider(c: MetaCreds, fetchFn: FetchFn = fetch as unknown as FetchFn): WaProvider {
  const call = async (path: string, init: { method: string; body?: unknown }) => {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20_000);
    try {
      const r = await fetchFn(GRAPH + path, { method: init.method, signal: ctl.signal, body: init.body === undefined ? undefined : JSON.stringify(init.body), headers: { authorization: `Bearer ${c.accessToken}`, 'content-type': 'application/json' } });
      return { status: r.status, json: ((await r.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
    } catch { return { status: 0, json: {} as Record<string, unknown> }; } finally { clearTimeout(timer); }
  };
  const errOf = (j: Record<string, unknown>) => { const e = (j.error ?? {}) as Record<string, unknown>; const d = (e.error_data ?? {}) as Record<string, unknown>; return { code: String(e.code ?? ''), sub: String(e.error_subcode ?? ''), msg: String(d.details ?? e.message ?? '').slice(0, 250), type: String(e.type ?? '') }; };
  const payload = (m: WaOut) => m.kind === 'text'
    ? { messaging_product: 'whatsapp', recipient_type: 'individual', to: m.to.replace(/^\+/, ''), type: 'text', text: { preview_url: false, body: m.text ?? '' } }
    : { messaging_product: 'whatsapp', recipient_type: 'individual', to: m.to.replace(/^\+/, ''), type: 'template',
        template: { name: m.template!.name, language: { code: m.template!.language }, ...((m.template!.params.length || m.template!.buttonPayloads?.some(Boolean)) ? { components: [...(m.template!.params.length ? [{ type: 'body', parameters: m.template!.params.map((t) => ({ type: 'text', text: t })) }] : []),
            ...(m.template!.buttonPayloads ?? []).flatMap((pl, i) => (pl ? [{ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: pl }] }] : []))] } : {}) } };
  return {
    async send(m) {
      const { status, json } = await call(`/${c.phoneNumberId}/messages`, { method: 'POST', body: payload(m) });
      const id = ((json.messages as { id?: string }[] | undefined) ?? [])[0]?.id;
      if (status >= 200 && status < 300 && id) return { ok: true, providerId: id };
      const e = errOf(json);
      // A timeout or dropped connection is NOT retried: the message may already have been accepted, and a second copy would reach the customer twice.
      if (status === 0) return { ok: false, error: 'No answer from WhatsApp. The message may or may not have been delivered, so it was not sent again.' };
      if (status === 401 || e.code === '190' || e.type === 'OAuthException' && e.code === '102') return { ok: false, authFailed: true, code: e.code, error: 'WhatsApp rejected the access token. Update it in WhatsApp settings.' };
      if (RATE.has(e.code) || status === 429) return { ok: false, retry: true, code: e.code, error: 'WhatsApp is limiting how fast messages can be sent. Retrying later.' };
      if (status >= 500) return { ok: false, retry: true, code: e.code, error: `WhatsApp is busy (${status})` };
      if (NO_RETRY.has(e.code)) return { ok: false, code: e.code, error: e.msg || `WhatsApp refused the message (${e.code})` };
      return { ok: false, code: e.code, error: e.msg || `WhatsApp refused the message (${status})` };
    },
    async verify() {
      const p = await call(`/${c.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, { method: 'GET' });
      if (p.status === 0 || p.status >= 500) return { ok: false, busy: true, detail: 'WhatsApp could not be reached. Try again in a minute.' };
      if (p.status !== 200) { const e = errOf(p.json); return { ok: false, detail: e.code === '190' || p.status === 401 ? 'WhatsApp rejected the access token. Create a new permanent token and paste it.' : e.msg || 'WhatsApp could not find this Phone Number ID. Check it and the token\'s access.' }; }
      const w = await call(`/${c.wabaId}?fields=name`, { method: 'GET' });
      if (w.status !== 200) return { ok: false, detail: 'The token cannot read this WhatsApp Business Account ID. Check the ID, and that the token\'s system user has access to the account.' };
      return { ok: true, detail: 'Connected', displayPhone: String(p.json.display_phone_number ?? ''), verifiedName: String(p.json.verified_name ?? ''), quality: String(p.json.quality_rating ?? '') };
    },
    async subscribeApp() {
      const r = await call(`/${c.wabaId}/subscribed_apps`, { method: 'POST' });
      if (r.status >= 200 && r.status < 300 && r.json.success !== false) return { ok: true };
      return { ok: false, error: errOf(r.json).msg || `WhatsApp refused (${r.status})` };
    },
    async listTemplates() {
      const out: MetaTemplate[] = [];
      let path = `/${c.wabaId}/message_templates?fields=name,language,category,status,rejected_reason,components,parameter_format&limit=100`;
      for (let page = 0; page < 10 && path; page++) {
        const r = await call(path, { method: 'GET' });
        if (r.status === 0 || r.status >= 500) return { ok: false, busy: true, error: 'WhatsApp could not be reached. Try again in a minute.' };
        if (r.status !== 200) return { ok: false, error: errOf(r.json).msg || 'WhatsApp refused the template request. Check the token\'s permissions (whatsapp_business_management).' };
        for (const t of (r.json.data as Record<string, unknown>[] | undefined) ?? []) out.push({ id: String(t.id ?? ''), name: String(t.name ?? ''), language: String(t.language ?? ''), category: String(t.category ?? 'UTILITY'), status: String(t.status ?? 'PENDING'),
          rejected_reason: t.rejected_reason ? String(t.rejected_reason) : undefined, parameter_format: t.parameter_format ? String(t.parameter_format) : undefined, components: Array.isArray(t.components) ? (t.components as Record<string, unknown>[]) : [] });
        const next = ((r.json.paging as { next?: string } | undefined)?.next) ?? '';
        path = next.startsWith(GRAPH) ? next.slice(GRAPH.length) : '';
      }
      return { ok: true, templates: out };
    },
  };
}

/** Turns a synced template into what Andaza can send: the body text, the number of {{n}} variables, and whether this template is supported. */
export function describeTemplate(t: MetaTemplate): { body: string; paramCount: number; supported: boolean; reason: string | null; buttons: { type: string; text: string }[] } {
  const comps = t.components ?? [];
  const body = String((comps.find((c) => c.type === 'BODY') as { text?: string } | undefined)?.text ?? '');
  const nums = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  const count = nums.length ? Math.max(...nums) : 0;
  let reason: string | null = null;
  if (t.parameter_format === 'NAMED' || /\{\{\s*[a-zA-Z_]/.test(body)) reason = 'Uses named variables. Only numbered variables ({{1}}, {{2}}) are supported.';
  else if (t.category === 'AUTHENTICATION') reason = 'Authentication (one-time code) templates are not used for order updates or campaigns.';
  else for (const c of comps) {
    if (c.type === 'HEADER' && c.format && c.format !== 'TEXT') { reason = 'Has a media header (image, video or document). Only text templates are supported for now.'; break; }
    if (c.type === 'HEADER' && /\{\{/.test(String(c.text ?? ''))) { reason = 'Has a variable in the header. Only body variables are supported for now.'; break; }
    if (c.type === 'BUTTONS') for (const b of (c.buttons as Record<string, unknown>[] | undefined) ?? []) {
      if ((b.type === 'URL' && /\{\{/.test(String(b.url ?? ''))) || b.type === 'COPY_CODE' || b.type === 'FLOW' || b.type === 'MPM' || b.type === 'CATALOG') reason = 'Has a button that needs extra values. Only plain buttons are supported for now.';
    }
    if (reason) break;
    if (['CAROUSEL', 'LIMITED_TIME_OFFER'].includes(String(c.type))) { reason = 'Carousel and limited-time-offer templates are not supported yet.'; break; }
  }
  if (!reason && !body) reason = 'Has no body text.';
  const buttons = comps.filter((c) => c.type === 'BUTTONS').flatMap((c) => ((c.buttons as Record<string, unknown>[] | undefined) ?? []).map((b) => ({ type: String(b.type ?? ''), text: String(b.text ?? '').slice(0, 40) }))).slice(0, 10);
  return { body, paramCount: count, supported: !reason, reason, buttons };
}
/** The body as the customer sees it, with the numbered variables filled in (for the message history). */
export const fillBody = (body: string, params: string[]) => body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n: string) => params[Number(n) - 1] ?? '');
/** WhatsApp rejects variables with line breaks, tabs, 5+ spaces in a row, or nothing at all. */
export const cleanParam = (s: string) => { const t = s.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 1000); return t || '-'; };
