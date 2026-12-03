import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { integrationEnvStatus } from '@/lib/server/env';
import { runEmailCron } from '@/lib/server/email';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const eq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Starts scheduled campaigns that are due and keeps sending queued email. Same secret as the sync cron. Call it every few minutes from any scheduler for on-time sends. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 503 });
  if (!eq(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!integrationEnvStatus().ready) return NextResponse.json({ error: 'Integrations are not configured' }, { status: 503 });
  return NextResponse.json(await runEmailCron(Date.now() + 52_000));
}
