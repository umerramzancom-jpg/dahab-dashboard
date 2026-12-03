import 'server-only';
import { loadKeyRing, type KeyRing } from '@/lib/integrations/crypto';

/** What the server needs for integrations. Reported on the Integrations page so a missing setting is obvious, not mysterious. */
export function integrationEnvStatus() {
  const missing: string[] = [];
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) missing.push('NEXT_PUBLIC_SUPABASE_URL');
  try { loadKeyRing(process.env); } catch (e) { missing.push(`INTEGRATION_ENCRYPTION_KEY (${(e as Error).message.includes('PREVIOUS') ? 'previous key invalid' : process.env.INTEGRATION_ENCRYPTION_KEY ? 'invalid' : 'not set'})`); }
  return { ready: missing.length === 0, missing, cronConfigured: !!process.env.CRON_SECRET, metaConfigured: !!metaEnv() };
}
export function keyRing(): KeyRing { return loadKeyRing(process.env); }

/** Meta app credentials. Optional: without them everything else works and the Meta card explains what is missing. */
export function metaEnv(): { appId: string; appSecret: string; version: string } | null {
  const appId = (process.env.META_APP_ID ?? '').trim(), appSecret = (process.env.META_APP_SECRET ?? '').trim();
  const version = (process.env.META_GRAPH_VERSION ?? 'v23.0').trim();
  if (!/^\d{5,25}$/.test(appId) || appSecret.length < 16 || !/^v\d{2}\.\d$/.test(version)) return null;
  return { appId, appSecret, version };
}

/** AI advisor (Replicate). Optional: without the key the Advisor page explains what is missing. Server only. */
export function aiEnv(): { token: string; model: string } | null {
  const token = (process.env.REPLICATE_API_TOKEN ?? '').trim();
  const model = (process.env.AI_MODEL ?? 'openai/gpt-5.6-luna').trim();
  if (token.length < 20 || !/^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,63}$/i.test(model)) return null;
  return { token, model };
}

/** Public address of this app, for links inside emails (unsubscribe). APP_URL if set, else the Vercel production domain, else the address the request came to. */
export function appUrl(requestOrigin?: string | null): string {
  const fromEnv = (process.env.APP_URL ?? '').trim().replace(/\/$/, '');
  if (/^https?:\/\/[^\s/]+$/i.test(fromEnv)) return fromEnv;
  const v = (process.env.VERCEL_PROJECT_PRODUCTION_URL ?? '').trim();
  if (/^[a-z0-9.-]+$/i.test(v) && v) return `https://${v}`;
  if (requestOrigin && /^https?:\/\/[^\s/]+$/i.test(requestOrigin)) return requestOrigin;
  throw new Error('APP_URL is not set. Add APP_URL (for example https://www.andaza.online) to your environment variables.');
}
