import 'server-only';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// The ONLY place the service role key is read. It bypasses Row Level Security, so it is used solely by server-only integration code,
// always after the caller's identity and ownership have been checked. Never import this file from a client component.
let client: SupabaseClient | null = null;
export function adminClient(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  return client;
}
