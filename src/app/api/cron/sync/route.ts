import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { resolveWooConfig } from '@/lib/integrations/config';
import { resolveMetaConfig } from '@/lib/integrations/meta-config';
import { adminClient } from '@/lib/server/admin';
import { integrationEnvStatus } from '@/lib/server/env';
import { integrationService } from '@/lib/server/integrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Scheduled sync (Vercel Cron, or any scheduler that sends `Authorization: Bearer <CRON_SECRET>`). Continues paused syncs first, then syncs what is due. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 });
  if (!eq(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const env = integrationEnvStatus();
  if (!env.ready) return NextResponse.json({ error: 'Integrations are not configured', missing: env.missing }, { status: 503 });

  const started = Date.now(), total = 52_000;
  const admin = adminClient(), svc = integrationService();
  const { data } = await admin.from('integrations').select('id,provider,status,config,sync_state,last_sync_at').eq('status', 'connected').order('last_sync_at', { ascending: true, nullsFirst: true }).limit(200);
  const due = (data ?? []).filter((i) => {
    const paused = ['products', 'orders', 'campaigns', 'insights'].includes((i.sync_state as { phase?: string } | null)?.phase ?? '');
    if (paused || !i.last_sync_at) return true;
    return Date.now() - new Date(i.last_sync_at).getTime() >= (i.provider === 'meta_ads' ? resolveMetaConfig(i.config) : resolveWooConfig(i.config)).sync_interval_hours * 3_600_000 - 60_000;
  });
  const out = { due: due.length, ran: 0, success: 0, partial: 0, error: 0, locked: 0, skippedForTime: 0 };
  for (const i of due) {
    const left = total - (Date.now() - started);
    if (left < 6_000) { out.skippedForTime++; continue; }
    const r = await svc.sync({ integrationId: i.id, trigger: 'cron', budgetMs: Math.min(left - 4_000, 40_000) });
    out.ran++; out[r.status === 'success' ? 'success' : r.status === 'partial' ? 'partial' : r.status === 'locked' ? 'locked' : 'error']++;
  }
  const { data: purged } = await admin.rpc('track_purge');                // retention: drop journey events older than each store's setting (no-op before migration 0014)
  return NextResponse.json({ ...out, trackingEventsPurged: typeof purged === 'number' ? purged : 0 });
}
