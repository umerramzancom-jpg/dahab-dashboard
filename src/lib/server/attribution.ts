import 'server-only';
import { attributeProject, LOOKBACK_DAYS } from '@/lib/attribution/engine';
import { adminClient } from './admin';

/** After an order arrives: attribute the store's recent orders. Never throws, so an attribution problem cannot fail the order webhook. */
export async function attributeAfterOrder(projectId: string) {
  try { return await attributeProject(adminClient(), projectId); } catch (e) { console.error('[attribution] failed:', (e as Error).message); return { checked: 0, recorded: 0 }; }
}
/** Cron: re-checks stores with recent orders, because a click or a message status can arrive after the order. */
export async function runAttributionCron(deadline: number) {
  const admin = adminClient(), out = { projects: 0, recorded: 0 };
  const { data } = await admin.from('orders').select('project_id').eq('source', 'woocommerce').not('customer_id', 'is', null).gte('created_at', new Date(Date.now() - LOOKBACK_DAYS * 86_400_000).toISOString()).limit(5000);
  for (const projectId of [...new Set(((data ?? []) as { project_id: string }[]).map((r) => r.project_id))]) {
    if (Date.now() > deadline) break;
    try { const r = await attributeProject(admin, projectId); out.projects++; out.recorded += r.recorded; } catch (e) { console.error('[attribution] cron failed:', (e as Error).message); }
  }
  return out;
}
