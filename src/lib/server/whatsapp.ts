import 'server-only';
import { NextResponse } from 'next/server';
import { cancelCampaign, connectWhatsapp, continueCampaign, deleteRule, disconnectWhatsapp, handleWhatsappWebhook, newVerifyToken, replyToCustomer, runDueWhatsapp, saveRule, sendTest, setTxOptin, startCampaign, syncTemplates, whatsappHandshake, type WaDeps } from '@/lib/whatsapp/service';
import { ServiceError } from '@/lib/integrations/service-errors';
import { adminClient } from './admin';
import { appUrl, integrationEnvStatus, keyRing } from './env';
import { audienceOf } from './email';
import { str } from './api';

export function whatsappDeps(requestOrigin?: string | null): WaDeps {
  const admin = adminClient();
  return { admin, keys: keyRing(), baseUrl: appUrl(requestOrigin), audience: (p, k) => audienceOf(admin, p, k) };
}

/** Owner actions, called through the shared handle() wrapper (login + same-origin + size limit). */
export async function whatsappAction(userId: string, body: Record<string, unknown>, origin: string | null) {
  const d = whatsappDeps(origin), projectId = str(body.projectId), action = str(body.action), campaignId = str(body.campaignId);
  if (!/^[0-9a-f-]{36}$/i.test(projectId) && !campaignId) throw new ServiceError('invalid_input', 'Invalid project', 400);
  if (campaignId && !/^[0-9a-f-]{36}$/i.test(campaignId)) throw new ServiceError('invalid_input', 'Invalid campaign', 400);
  switch (action) {
    case 'connect': return connectWhatsapp(d, userId, { ...body, projectId });
    case 'verify_token': return newVerifyToken(d, userId, projectId);
    case 'tx_optin': return setTxOptin(d, userId, { projectId, value: body.value });
    case 'disconnect': return disconnectWhatsapp(d, userId, projectId);
    case 'sync': return syncTemplates(d, userId, projectId);
    case 'save_rule': return saveRule(d, userId, { ...body, projectId });
    case 'delete_rule': return deleteRule(d, userId, { projectId, event: body.event });
    case 'test': return sendTest(d, userId, { ...body, projectId });
    case 'reply': return replyToCustomer(d, userId, { projectId, customerId: body.customerId, body: body.text });
    case 'start': return startCampaign(d, userId, { campaignId });
    case 'continue': return continueCampaign(d, userId, { campaignId });
    case 'cancel': return cancelCampaign(d, userId, { campaignId });
    case 'ai_reply': { const { whatsappReplyDrafts } = await import('./whatsapp-ai'); return whatsappReplyDrafts(userId, body); }
    default: throw new ServiceError('invalid_input', 'Unknown action', 400);
  }
}

const UUID = /^[0-9a-f-]{36}$/i;
/** GET /api/webhooks/whatsapp/<connection id>: Meta's one-time handshake when the webhook URL is saved. */
export async function handleWhatsappVerify(req: Request, id: string): Promise<NextResponse> {
  try {
    if (!UUID.test(id) || !integrationEnvStatus().ready) return new NextResponse('Not found', { status: 404 });
    const q = new URL(req.url).searchParams;
    const challenge = await whatsappHandshake(whatsappDeps(null), id, { mode: q.get('hub.mode'), token: q.get('hub.verify_token'), challenge: q.get('hub.challenge') });
    return challenge ? new NextResponse(challenge, { status: 200, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } }) : new NextResponse('Forbidden', { status: 403 });
  } catch (e) { console.error('[whatsapp verify] unexpected error:', (e as Error).message); return new NextResponse('Error', { status: 500 }); }
}
/** POST /api/webhooks/whatsapp/<connection id>: public, every request must carry a valid X-Hub-Signature-256. */
export async function handleWhatsappHook(req: Request, id: string): Promise<NextResponse> {
  try {
    if (!UUID.test(id)) return NextResponse.json({ ok: false }, { status: 404 });
    if (!integrationEnvStatus().ready) return NextResponse.json({ ok: false }, { status: 503 });
    const raw = await req.text();
    if (raw.length > 1_000_000) return NextResponse.json({ ok: false }, { status: 413 });
    const origin = new URL(req.url).origin;
    const r = await handleWhatsappWebhook(whatsappDeps(origin), id, raw, req.headers.get('x-hub-signature-256'));
    if (r.status === 200 && r.taps?.length) { const { handleConfirmationTaps } = await import('./confirmation'); await handleConfirmationTaps(origin, r.taps); }     // a failure here returns 500 so Meta delivers again
    return NextResponse.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
  } catch (e) { console.error('[whatsapp webhook] unexpected error:', (e as Error).message); return NextResponse.json({ ok: false }, { status: 500 }); }
}
export const runWhatsappCron = (deadline: number) => runDueWhatsapp(whatsappDeps(null), deadline);
