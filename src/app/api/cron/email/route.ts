import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { integrationEnvStatus } from '@/lib/server/env';
import { runEmailCron } from '@/lib/server/email';
import { runWhatsappCron } from '@/lib/server/whatsapp';
import { runConfirmationCron } from '@/lib/server/confirmation';
import { runAttributionCron } from '@/lib/server/attribution';
import { runAutomationCron } from '@/lib/server/automation';
import { runSpinReminders } from '@/lib/server/spin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Runs due automations, starts scheduled email and WhatsApp campaigns, and keeps sending queued messages. Same secret as the sync cron. Call it every few minutes from any scheduler for on-time sends. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 });
  if (!eq(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!integrationEnvStatus().ready) return NextResponse.json({ error: 'Integrations are not configured' }, { status: 503 });
  const start = Date.now();
  const automations = await runAutomationCron(start + 18_000).catch((e) => { console.error('[cron] automations failed:', (e as Error).message); return { error: true }; });
  const email = await runEmailCron(start + 34_000).catch((e) => { console.error('[cron] email failed:', (e as Error).message); return { error: true }; });
  const spin = await runSpinReminders(start + 44_000).catch((e) => { console.error('[cron] spin failed:', (e as Error).message); return { error: true }; });
  const whatsapp = await runWhatsappCron(start + 52_000).catch((e) => { console.error('[cron] whatsapp failed:', (e as Error).message); return { error: true }; });
  const attribution = await runAttributionCron(start + 57_000).catch((e) => { console.error('[cron] attribution failed:', (e as Error).message); return { error: true }; });
  const confirmation = await runConfirmationCron(start + 58_000).catch((e) => { console.error('[cron] confirmation failed:', (e as Error).message); return { error: true }; });
  return NextResponse.json({ automations, email, spin, whatsapp, attribution, confirmation });
}
