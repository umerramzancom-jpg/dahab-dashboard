// Meta WhatsApp webhooks: GET verification handshake, POST signature (X-Hub-Signature-256 = HMAC-SHA256 of the raw body with the App Secret), and payload parsing.
import { createHmac, timingSafeEqual } from 'node:crypto';

const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
export function verifyMetaSignature(raw: string, header: string | null, appSecret: string): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  return eq(header.slice(7).toLowerCase(), createHmac('sha256', appSecret).update(raw).digest('hex'));
}
export const signMeta = (raw: string, appSecret: string) => 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex');
/** The GET handshake: returns the challenge to echo, or null when the token is wrong. */
export function verifyHandshake(q: { mode: string | null; token: string | null; challenge: string | null }, expected: string): string | null {
  if (q.mode !== 'subscribe' || !q.token || !q.challenge || !eq(q.token, expected) || !/^[\w-]{1,200}$/.test(q.challenge)) return null;
  return q.challenge;
}

export interface WaStatus { id: string; status: 'sent' | 'delivered' | 'read' | 'failed'; at: string; code: string | null; error: string | null }
export interface WaInbound { id: string; phone: string; body: string; type: string; at: string; payload: string | null }
export interface WaTemplateEvent { metaId: string; status: string; reason: string | null }
export interface ParsedHook { statuses: WaStatus[]; inbound: WaInbound[]; templates: WaTemplateEvent[] }
const iso = (ts: unknown) => { const n = Number(ts); return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString(); };

/** Only items for the connected phone number are returned. Media is never downloaded: a media message is stored as a short label. */
export function parseMetaPayload(body: unknown, phoneNumberId: string): ParsedHook {
  const out: ParsedHook = { statuses: [], inbound: [], templates: [] };
  const b = body as { object?: string; entry?: { changes?: { field?: string; value?: Record<string, unknown> }[] }[] };
  if (!b || b.object !== 'whatsapp_business_account' || !Array.isArray(b.entry)) return out;
  for (const e of b.entry) for (const ch of e.changes ?? []) {
    const v = ch.value ?? {};
    if (ch.field === 'message_template_status_update') {
      const id = String(v.message_template_id ?? ''), ev = String(v.event ?? '').toUpperCase();
      if (id && ev) out.templates.push({ metaId: id, status: ev === 'FLAGGED' ? 'APPROVED' : ev, reason: v.reason && String(v.reason) !== 'NONE' ? String(v.reason).slice(0, 300) : null });
      continue;
    }
    if (ch.field !== 'messages') continue;
    if (String((v.metadata as { phone_number_id?: string } | undefined)?.phone_number_id ?? '') !== phoneNumberId) continue;
    for (const s of (v.statuses as Record<string, unknown>[] | undefined) ?? []) {
      const st = String(s.status ?? ''); if (!['sent', 'delivered', 'read', 'failed'].includes(st) || !s.id) continue;
      const err = ((s.errors as Record<string, unknown>[] | undefined) ?? [])[0];
      out.statuses.push({ id: String(s.id), status: st as WaStatus['status'], at: iso(s.timestamp), code: err?.code != null ? String(err.code) : null, error: err ? String((err.error_data as { details?: string } | undefined)?.details ?? err.message ?? err.title ?? '').slice(0, 300) : null });
    }
    for (const m of (v.messages as Record<string, unknown>[] | undefined) ?? []) {
      const from = String(m.from ?? '').replace(/\D/g, ''), type = String(m.type ?? 'unknown');
      if (!m.id || !/^[1-9]\d{7,14}$/.test(from)) continue;
      const text = type === 'text' ? String((m.text as { body?: string } | undefined)?.body ?? '')
        : type === 'button' ? String((m.button as { text?: string } | undefined)?.text ?? '')
        : type === 'interactive' ? String(((m.interactive as Record<string, { title?: string }> | undefined)?.button_reply ?? (m.interactive as Record<string, { title?: string }> | undefined)?.list_reply)?.title ?? '')
        : `[${type} message]`;
      // the tap on a quick-reply button of one of our templates carries the payload we put on it
      const payload = type === 'button' ? String((m.button as { payload?: string } | undefined)?.payload ?? '') : type === 'interactive' ? String(((m.interactive as Record<string, { id?: string }> | undefined)?.button_reply)?.id ?? '') : '';
      out.inbound.push({ id: String(m.id), phone: '+' + from, body: text.slice(0, 4096), type: type.slice(0, 30), at: iso(m.timestamp), payload: payload ? payload.slice(0, 300) : null });
    }
  }
  return out;
}
