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
