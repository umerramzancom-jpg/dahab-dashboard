import { loadProject, requireUser } from '@/lib/load';
import { isSchemaMissing, MIGRATION_HELP } from '@/lib/db-errors';
import type { IntegrationView, RunView } from '@/lib/integrations/view';
import { integrationEnvStatus } from '@/lib/server/env';
import { IntegrationsClient } from './integrations-client';

export default async function IntegrationsPage({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { projectId } = await params;
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);
  const { project } = await loadProject(projectId);
  const { supabase } = await requireUser();
  const env = integrationEnvStatus();
  const { data, error } = await supabase.from('integrations')
    .select('id,provider,display_name,external_account_id,status,config,sync_state,last_sync_at,last_sync_status,last_error,connected_at,disconnected_at')
    .eq('project_id', projectId).order('created_at', { ascending: true });
  const list = (data ?? []) as Omit<IntegrationView, 'products' | 'orders' | 'campaigns' | 'metricDays'>[];
  const counts = await Promise.all(list.map(async (i) => {
    if (i.provider === 'meta_ads') {
      const [c, m] = await Promise.all([
        supabase.from('campaigns').select('id', { count: 'exact', head: true }).eq('integration_id', i.id),
        supabase.from('daily_ad_metrics').select('id', { count: 'exact', head: true }).eq('integration_id', i.id),
      ]);
      return { products: 0, orders: 0, campaigns: c.count ?? 0, metricDays: m.count ?? 0 };
    }
    const [p, o] = await Promise.all([
      supabase.from('products').select('id', { count: 'exact', head: true }).eq('integration_id', i.id),
      supabase.from('orders').select('id', { count: 'exact', head: true }).eq('integration_id', i.id),
    ]);
    return { products: p.count ?? 0, orders: o.count ?? 0, campaigns: 0, metricDays: 0 };
  }));
  const integrations: IntegrationView[] = list.map((i, n) => ({ ...i, ...counts[n] }));
  const { data: runs } = list.length
    ? await supabase.from('sync_runs').select('id,integration_id,trigger,status,started_at,duration_ms,stats,error').eq('project_id', projectId).order('started_at', { ascending: false }).limit(60)
    : { data: [] };
  return <IntegrationsClient projectId={projectId} currency={project.currency} timezone={project.timezone} ready={env.ready} missing={env.missing} cronConfigured={env.cronConfigured} metaConfigured={env.metaConfigured} metaSession={one(sp.meta_session)} metaError={one(sp.meta_error)}
    integrations={integrations} runs={(runs ?? []) as RunView[]} error={error ? (isSchemaMissing(error) ? MIGRATION_HELP.replace('the missing migration file(s)', 'supabase/migrations/0008_integrations.sql') : error.message) : null} />;
}
