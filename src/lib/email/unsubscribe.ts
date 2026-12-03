// Signed unsubscribe links. The token holds the store and customer ids and a signature made with a key derived from the server's encryption key, so it cannot be forged or guessed
// and needs no database lookup to check. It can only ever do one thing: stop marketing email for that customer.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { KeyRing } from '../integrations/crypto.ts';

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const macKey = (k: Buffer) => createHmac('sha256', k).update('andaza:unsubscribe:v1').digest();
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export function unsubToken(projectId: string, customerId: string, ring: KeyRing): string {
  const payload = b64(`${projectId}.${customerId}`);
  return `${payload}.${b64(createHmac('sha256', macKey(ring.current)).update(payload).digest())}`;
}
export function readUnsubToken(token: string, ring: KeyRing): { projectId: string; customerId: string } | null {
  const [payload, sig, extra] = String(token).split('.');
  if (!payload || !sig || extra !== undefined || token.length > 400) return null;
  const ok = [ring.current, ring.previous].some((k) => { if (!k) return false; const a = Buffer.from(b64(createHmac('sha256', macKey(k)).update(payload).digest())), b = Buffer.from(sig); return a.length === b.length && timingSafeEqual(a, b); });
  if (!ok) return null;
  const m = Buffer.from(payload, 'base64url').toString('utf8').match(new RegExp(`^(${UUID})\\.(${UUID})$`, 'i'));
  return m ? { projectId: m[1].toLowerCase(), customerId: m[2].toLowerCase() } : null;
}
