import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { integrationEnvStatus } from '@/lib/server/env';
import { runSpinReminders } from '@/lib/server/spin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Sends the Spin and win reminders that are due, and nothing else, so it is cheap enough to call every minute. Same secret as the other cron routes. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 });
  if (!eq(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!integrationEnvStatus().ready) return NextResponse.json({ error: 'Integrations are not configured' }, { status: 503 });
  const spin = await runSpinReminders(Date.now() + 50_000).catch((e) => { console.error('[cron] spin failed:', (e as Error).message); return { error: true }; });
  return NextResponse.json({ spin });
}
