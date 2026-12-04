import { createClient } from '@/lib/supabase/server';
import { loadOrders } from '@/lib/load-orders';
import { DEFAULT_SEGMENTS } from '@/lib/crm/segments';
import { buildReport, type Filters, type MsgStat, type Report, type Source, type Touch } from './report';

const missing = (m?: string | null) => !!m && !/permission denied/i.test(m) && /attribution_|campaign_message_stats|automation_|whatsapp_|email_campaigns|schema cache|does not exist|42P01|42883|PGRST20[25]/i.test(m);
/** The UTC instant of 00:00 on a store-local date (handles the zone's offset on that day). */
export function localMidnight(date: string, tz: string): number {
  const utc = Date.parse(date + 'T00:00:00Z');
  try { const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(utc)).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
    const m = /GMT([+-])(\d\d):?(\d\d)?/.exec(part); const off = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0; return utc - off * 60_000; } catch { return utc; }
}
export interface SegmentOption { key: string; name: string }

/** Everything the Campaign analytics page shows, for one store and one date range (store-local dates, inclusive). */
export async function loadCampaignAnalytics(projectId: string, range: { from: string; to: string }, filters: Filters, tz = 'UTC'): Promise<{ report: Report | null; segments: SegmentOption[]; needsMigration: boolean; error: string | null }> {
  const supabase = await createClient();
  const start = new Date(localMidnight(range.from, tz)).toISOString(), end = new Date(localMidnight(range.to, tz) + 86_400_000).toISOString();
  const [stats, touch, ec, wc, au, seg, ord] = await Promise.all([
    supabase.rpc('campaign_message_stats', { p_project: projectId, p_from: start, p_to: end }),
    supabase.from('attribution_touchpoints').select('order_id,level,channel,source_kind,email_campaign_id,whatsapp_campaign_id,automation_id').eq('project_id', projectId).limit(20000),
    supabase.from('email_campaigns').select('id,name,audience').eq('project_id', projectId),
    supabase.from('whatsapp_campaigns').select('id,name,audience').eq('project_id', projectId),
    supabase.from('automation_workflows').select('id,name,trigger,trigger_value').eq('project_id', projectId),
    supabase.from('customer_segments').select('id,name').eq('project_id', projectId),
    loadOrders(projectId)]);
  const err = stats.error ?? touch.error ?? ec.error ?? wc.error ?? au.error;
  const segments: SegmentOption[] = [...DEFAULT_SEGMENTS.filter((s) => s.key !== 'all' && s.available).map((s) => ({ key: s.key, name: s.name })), ...((seg.data ?? []) as { id: string; name: string }[]).map((s) => ({ key: `custom:${s.id}`, name: s.name }))];
  if (err) return { report: null, segments, needsMigration: missing(err.message), error: missing(err.message) ? null : err.message };
  const sources: Source[] = [
    ...((ec.data ?? []) as { id: string; name: string; audience: string }[]).map((c) => ({ kind: 'email_campaign' as const, id: c.id, name: c.name, channel: 'email' as const, segment: c.audience })),
    ...((wc.data ?? []) as { id: string; name: string; audience: string }[]).map((c) => ({ kind: 'whatsapp_campaign' as const, id: c.id, name: c.name, channel: 'whatsapp' as const, segment: c.audience })),
    ...((au.data ?? []) as { id: string; name: string; trigger: string; trigger_value: string | null }[]).map((a) => ({ kind: 'automation' as const, id: a.id, name: a.name, channel: 'mixed' as const, segment: a.trigger === 'segment_entered' ? a.trigger_value : null })),
  ];
  const orders = ord.orders.filter((o) => o.order_date >= range.from && o.order_date <= range.to);
  return { report: buildReport(sources, (stats.data ?? []) as MsgStat[], (touch.data ?? []) as Touch[], orders, { countShipping: true, writeOffReturnedCost: false }, filters), segments, needsMigration: false, error: ord.error };
}
