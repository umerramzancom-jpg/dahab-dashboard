// Signed, short-lived "state" for the Meta sign-in. It ties the callback to the user, the project and the exact browser that started the flow
// (a random nonce is also kept in an httpOnly cookie), so a forged or replayed callback is rejected.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface OAuthState { u: string; p: string; i: string | null; n: string; e: number }   // user, project, integration being renewed, nonce, expiry (ms)
export const STATE_TTL_MS = 10 * 60 * 1000;
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const macKey = (key: Buffer) => createHmac('sha256', key).update('meta-oauth-state:v1').digest();     // derived, so the encryption key itself is never used for signing

export const newNonce = () => randomBytes(18).toString('base64url');
export function signState(s: OAuthState, key: Buffer): string {
  const body = b64(JSON.stringify(s));
  return `${body}.${b64(createHmac('sha256', macKey(key)).update(body).digest())}`;
}
/** Returns the state if the signature is valid and it has not expired; otherwise null. */
export function verifyState(token: string, key: Buffer, now = Date.now()): OAuthState | null {
  const [body, sig, extra] = String(token ?? '').split('.');
  if (!body || !sig || extra !== undefined || token.length > 1500) return null;
  const want = createHmac('sha256', macKey(key)).update(body).digest();
  let got: Buffer; try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as OAuthState;
    if (typeof s.u !== 'string' || typeof s.p !== 'string' || typeof s.n !== 'string' || typeof s.e !== 'number' || (s.i !== null && typeof s.i !== 'string')) return null;
    return s.e > now ? s : null;
  } catch { return null; }
}
export const nonceMatches = (a: string | undefined, b: string) => !!a && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
