import 'server-only';
import { NextResponse } from 'next/server';
import { createSecret, handleSpinWebhook, MAX_BODY, resetWin, runSpinCron, saveSettings, sendNow, skipWin, spinOrderPlaced, type SpinDeps } from '@/lib/spin/engine';
import { ServiceError } from '@/lib/integrations/service-errors';
import { adminClient } from './admin';
import { integrationEnvStatus, keyRing } from './env';
import { whatsappDeps } from './whatsapp';
import { str } from './api';
import { spinInsights, spinTemplateDraft } from './spin-ai';

const spinDeps = (origin?: string | null): SpinDeps => ({ admin: adminClient(), wa: whatsappDeps(origin), keys: keyRing() });

/** POST /api/webhooks/spin/<project id>: public, but every message must carry a valid signature. */
export async function handleSpinHook(req: Request, projectId: string): Promise<NextResponse> {
  try {
    if (!integrationEnvStatus().ready) return NextResponse.json({ ok: false }, { status: 503 });
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return NextResponse.json({ ok: false }, { status: 413 });
    const raw = await req.text(); if (raw.length > MAX_BODY) return NextResponse.json({ ok: false }, { status: 413 });
    const r = await handleSpinWebhook(spinDeps(new URL(req.url).origin), projectId, raw, { timestamp: req.headers.get('x-andaza-timestamp'), signature: req.headers.get('x-andaza-signature') });
    return NextResponse.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
  } catch (e) { console.error('[spin] webhook error:', (e as Error).message); return NextResponse.json({ ok: false }, { status: 500 }); }
}
/** After a store order arrives. Never throws. */
export const spinAfterOrder = (projectId: string, orderExternalId: string) => spinOrderPlaced(adminClient(), projectId, orderExternalId);
export const runSpinReminders = (deadline: number) => runSpinCron(spinDeps(null), deadline);

/** Owner actions, called through the shared handle() wrapper (login + same-origin + size limit). */
export async function spinAction(userId: string, body: Record<string, unknown>) {
  const d = spinDeps(null), action = str(body.action);
  switch (action) {
    case 'save': return saveSettings(d, userId, body);
    case 'create_secret': return createSecret(d, userId, { projectId: str(body.projectId) });
    case 'send_now': return sendNow(d, userId, { id: str(body.id) });
    case 'reset': return resetWin(d, userId, { id: str(body.id), coupon_code: body.coupon_code, expires_at: body.expires_at, set_expires: body.set_expires, send_now: body.send_now });
    case 'ai_insights': return spinInsights(userId, body);
    case 'ai_template': return spinTemplateDraft(userId, body);
    case 'skip': return skipWin(d, userId, { id: str(body.id) });
    default: throw new ServiceError('invalid_input', 'Unknown action', 400);
  }
}
