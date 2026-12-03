import type { SupabaseClient } from '@supabase/supabase-js';
import { hostSet } from './utm.ts';

/** The websites whose links may be tagged: the connected store and the hosts allowed in website tracking. */
export async function storeHosts(admin: SupabaseClient, projectId: string): Promise<Set<string>> {
  const [i, t] = await Promise.all([
    admin.from('integrations').select('external_account_id,config').eq('project_id', projectId).eq('provider', 'woocommerce').neq('status', 'disconnected').limit(1).maybeSingle(),
    admin.from('tracking_sites').select('allowed_hosts').eq('project_id', projectId).maybeSingle()]);
  const cfg = ((i.data as { config?: { store_base_url?: string } } | null)?.config ?? {}), acct = (i.data as { external_account_id?: string } | null)?.external_account_id;
  return hostSet([cfg.store_base_url ?? '', acct ?? '', ...(((t.data as { allowed_hosts?: string[] } | null)?.allowed_hosts) ?? [])].filter(Boolean));
}
