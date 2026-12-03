// Resend webhooks are signed with Svix: HMAC-SHA256 over "<id>.<timestamp>.<body>" using the base64 part of the signing secret (whsec_...).
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifySvix(raw: string, h: { id: string | null; timestamp: string | null; signature: string | null }, secret: string, nowMs: number, toleranceSec = 300): boolean {
  if (!h.id || !h.timestamp || !h.signature || !secret) return false;
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > toleranceSec) return false;
  let key: Buffer; try { key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64'); } catch { return false; }
  if (key.length < 8) return false;
  const expected = Buffer.from(createHmac('sha256', key).update(`${h.id}.${h.timestamp}.${raw}`).digest('base64'));
  return h.signature.split(' ').some((part) => { const [v, sig] = part.split(','); if (v !== 'v1' || !sig) return false; const b = Buffer.from(sig); return b.length === expected.length && timingSafeEqual(b, expected); });
}
export function signSvix(raw: string, id: string, timestamp: string, secret: string): string {
  return 'v1,' + createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${timestamp}.${raw}`).digest('base64');
}
const MAP: Record<string, string> = { 'email.delivered': 'delivered', 'email.bounced': 'bounced', 'email.complained': 'complained', 'email.opened': 'opened', 'email.clicked': 'clicked', 'email.failed': 'failed' };
export function mapResendEvent(body: unknown): { type: string; providerId: string; at: string; hard: boolean } | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { type?: string; created_at?: string; data?: { email_id?: string; bounce?: { type?: string } } };
  const type = MAP[String(b.type)]; const id = b.data?.email_id;
  if (!type || typeof id !== 'string' || !id) return null;
  const t = Date.parse(String(b.created_at));
  return { type, providerId: id, at: new Date(Number.isFinite(t) ? t : Date.now()).toISOString(), hard: String(b.data?.bounce?.type ?? 'permanent').toLowerCase() !== 'transient' };
}
