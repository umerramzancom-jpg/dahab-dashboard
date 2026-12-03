// Authenticated encryption for integration credentials (AES-256-GCM). The key lives only in server environment
// variables, never in the database. Each ciphertext is bound to its integration (AAD), so it cannot be swapped between rows.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface KeyRing { current: Buffer; previous?: Buffer }
const FORMAT = 'v1';

export function parseKey(b64: string | undefined, name = 'INTEGRATION_ENCRYPTION_KEY'): Buffer {
  const raw = (b64 ?? '').trim();
  const key = Buffer.from(raw, 'base64');
  if (!raw || key.length !== 32 || key.toString('base64').replace(/=+$/, '') !== raw.replace(/=+$/, '')) {
    throw new Error(`${name} must be 32 random bytes, base64-encoded. Generate one with: openssl rand -base64 32`);
  }
  return key;
}
export function loadKeyRing(env: Record<string, string | undefined>): KeyRing {
  return { current: parseKey(env.INTEGRATION_ENCRYPTION_KEY), previous: env.INTEGRATION_ENCRYPTION_KEY_PREVIOUS ? parseKey(env.INTEGRATION_ENCRYPTION_KEY_PREVIOUS, 'INTEGRATION_ENCRYPTION_KEY_PREVIOUS') : undefined };
}
export const aadFor = (integrationId: string) => `integration:${integrationId}`;

/** Output: v1.<iv>.<tag>.<ciphertext> (base64url). A fresh random 96-bit IV is used for every call. */
export function encryptJson(payload: unknown, key: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final()]);
  return [FORMAT, iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export class DecryptError extends Error { constructor() { super('Stored credentials could not be decrypted (wrong or rotated encryption key?)'); this.name = 'DecryptError'; } }

/** Tries the current key, then the previous one (for key rotation). `usedPrevious` tells the caller to re-encrypt. */
export function decryptJson<T = unknown>(token: string, ring: KeyRing, aad: string): { value: T; usedPrevious: boolean } {
  const parts = String(token).split('.');
  if (parts.length !== 4 || parts[0] !== FORMAT) throw new DecryptError();
  const [, iv, tag, ct] = parts;
  for (const [key, usedPrevious] of [[ring.current, false], [ring.previous, true]] as const) {
    if (!key) continue;
    try {
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      d.setAAD(Buffer.from(aad));
      d.setAuthTag(Buffer.from(tag, 'base64url'));
      const plain = Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
      return { value: JSON.parse(plain) as T, usedPrevious };
    } catch { /* wrong key, tampering or wrong AAD: try the next key */ }
  }
  throw new DecryptError();
}
