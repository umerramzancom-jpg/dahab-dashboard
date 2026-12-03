import 'server-only';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// The ONLY place the service role key is read. It bypasses Row Level Security, so it is used solely by server-only integration code,
// always after the caller's identity and ownership have been checked. Never import this file from a client component.
let client: SupabaseClient | null = null;
export function adminClient(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  // A pasted anon key (or a key from another project) makes every lookup silently return nothing, because Row Level Security still applies.
  if (key.startsWith('sb_publishable_')) throw new Error('SUPABASE_SERVICE_ROLE_KEY holds a publishable key. Use the secret (service_role) key from Supabase > Project Settings > API.');
  if (key.startsWith('eyJ')) {
    let role = '';
    try { role = JSON.parse(Buffer.from(key.split('.')[1] ?? '', 'base64url').toString('utf8')).role ?? ''; } catch { /* not a JWT */ }
    if (role && role !== 'service_role') throw new Error(`SUPABASE_SERVICE_ROLE_KEY holds a "${role}" key. Use the service_role secret from Supabase > Project Settings > API.`);
  }
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  return client;
}
