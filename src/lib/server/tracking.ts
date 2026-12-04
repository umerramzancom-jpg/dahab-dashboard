import 'server-only';
import { NextResponse } from 'next/server';
import { ingestBrowser, processWebhook, rotateSecret, setupSite, type Reply } from '@/lib/tracking/service';
import { MAX_BODY } from '@/lib/tracking/validate';
import { queueOrderEmails } from '@/lib/email/service';
import { whatsappDeps } from './whatsapp';
import { attributeAfterOrder } from './attribution';
import { startOrderConfirmation } from './confirmation';
import { spinAfterOrder } from './spin';
import { queueOrderAutomations } from './automation';
import { queueOrderWhatsapp } from '@/lib/whatsapp/service';
import { emailDeps } from './email';
import { adminClient } from './admin';
import { integrationEnvStatus, keyRing } from './env';
import { str } from './api';

const cors = (origin?: string): Record<string, string> => ({ 'cache-control': 'no-store', ...(origin ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}) });
const reply = (r: Reply) => NextResponse.json(r.body, { status: r.status, headers: cors(r.allowOrigin) });
const clientIp = (req: Request) => (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim().slice(0, 64) || 'unknown';

/** POST /api/track: public, called by the tracking script from the store's own website. */
export async function handleTrack(req: Request): Promise<NextResponse> {
  try {
    if (!integrationEnvStatus().ready) return NextResponse.json({ ok: false }, { status: 503, headers: cors() });
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return NextResponse.json({ ok: false }, { status: 413, headers: cors() });
    return reply(await ingestBrowser(adminClient(), await req.text(), req.headers.get('origin'), clientIp(req)));
  } catch (e) { console.error('[track] unexpected error:', (e as Error).message); return NextResponse.json({ ok: false }, { status: 500, headers: cors() }); }
}
export function handleTrackPreflight(req: Request): NextResponse {
  const origin = req.headers.get('origin');            // preflight carries no site key; the POST itself is what gets checked
  return new NextResponse(null, { status: 204, headers: { ...cors(origin ?? undefined), 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } });
}

/** POST /api/webhooks/woocommerce/<site id>: public, but every request must carry a valid signature. */
export async function handleWebhook(req: Request, siteId: string): Promise<NextResponse> {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(siteId)) return NextResponse.json({ ok: false }, { status: 404 });
    if (!integrationEnvStatus().ready) return NextResponse.json({ ok: false }, { status: 503 });
    const raw = await req.text();
    if (raw.length > 1_000_000) return NextResponse.json({ ok: false }, { status: 413 });
    const r = await processWebhook(adminClient(), keyRing(), siteId, raw, { signature: req.headers.get('x-wc-webhook-signature'), deliveryId: req.headers.get('x-wc-webhook-delivery-id'), topic: req.headers.get('x-wc-webhook-topic') },
      { onOrder: async (projectId, order, currency) => { const origin = new URL(req.url).origin; await queueOrderEmails(emailDeps(origin), projectId, order, currency); await queueOrderWhatsapp(whatsappDeps(origin), projectId, order, currency); await queueOrderAutomations(origin, projectId, order, currency); await attributeAfterOrder(projectId); await spinAfterOrder(projectId, String((order as { id?: unknown }).id ?? '')); await startOrderConfirmation(origin, projectId, order, currency); } });
    return NextResponse.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
  } catch (e) { console.error('[webhook] unexpected error:', (e as Error).message); return NextResponse.json({ ok: false }, { status: 500 }); }
}

/** Owner actions (called through the shared handle() wrapper): set up tracking, or change the webhook secret. */
export async function trackingAction(userId: string, body: Record<string, unknown>) {
  const projectId = str(body.projectId), action = str(body.action);
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return { error: 'Invalid project' };
  if (action === 'setup') return setupSite(adminClient(), keyRing(), userId, projectId);
  if (action === 'rotate') return rotateSecret(adminClient(), keyRing(), userId, projectId);
  return { error: 'Unknown action' };
}
