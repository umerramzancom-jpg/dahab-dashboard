import 'server-only';
import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CUSTOMER_COLS, type CustomerRecord } from '@/lib/crm/load';
import { abandonedIds } from '@/lib/crm/journey';
import { segmentMembership, type CustomSegment } from '@/lib/crm/segment-data';
import { localISO } from '@/lib/dates';
import { loadOrders } from '@/lib/load-orders';
import { pageAll } from '@/lib/load-campaigns';
import { cancelCampaign, connectEmail, continueCampaign, disconnectEmail, handleResendWebhook, runDueEmail, saveWebhookSecret, sendTest, startCampaign, unsubscribeByToken, type EmailDeps } from '@/lib/email/service';
import { ServiceError } from '@/lib/integrations/service-errors';
import { adminClient } from './admin';
import { appUrl, integrationEnvStatus, keyRing } from './env';
import { str } from './api';

/** Everyone in a segment (or all customers). Consent is NOT decided here: the database re-checks it for each message. */
export async function audienceOf(admin: SupabaseClient, projectId: string, key: string): Promise<string[]> {
  const { data: project } = await admin.from('projects').select('timezone').eq('id', projectId).maybeSingle();
  const [cust, { orders }, seg, ev] = await Promise.all([
    pageAll<CustomerRecord>((f, t) => admin.from('customers').select(CUSTOMER_COLS).eq('project_id', projectId).is('deleted_at', null).order('id').range(f, t)),
    loadOrders(projectId, admin),
    admin.from('customer_segments').select('id,name,description,match,rules,created_at').eq('project_id', projectId),
    admin.from('tracking_events').select('customer_id,type,occurred_at').eq('project_id', projectId).in('type', ['checkout_started', 'checkout_abandoned']).not('customer_id', 'is', null).gte('occurred_at', new Date(Date.now() - 30 * 86400000).toISOString()).limit(5000),
  ]);
  if (cust.error) throw new ServiceError('internal', 'Could not load customers', 500);
  if (key === 'all') return cust.rows.map((c) => c.id);
  const today = localISO(new Date(), (project as { timezone?: string } | null)?.timezone ?? 'UTC');
  const { members } = segmentMembership(cust.rows, orders, ((seg.data ?? []) as CustomSegment[]), today, abandonedIds((ev.data ?? []) as { customer_id: string | null; type: string; occurred_at: string }[], orders));
  return [...(members.get(key) ?? [])];
}
export function emailDeps(requestOrigin?: string | null): EmailDeps {
  const admin = adminClient();
  return { admin, keys: keyRing(), baseUrl: appUrl(requestOrigin), audience: (p, k) => audienceOf(admin, p, k) };
}

/** Owner actions, called through the shared handle() wrapper (login + same-origin + size limit). */
export async function emailAction(userId: string, body: Record<string, unknown>, origin: string | null) {
  const d = emailDeps(origin), projectId = str(body.projectId), action = str(body.action);
  if (!/^[0-9a-f-]{36}$/i.test(projectId) && !str(body.campaignId)) throw new ServiceError('invalid_input', 'Invalid project', 400);
  const campaignId = str(body.campaignId);
  if (campaignId && !/^[0-9a-f-]{36}$/i.test(campaignId)) throw new ServiceError('invalid_input', 'Invalid campaign', 400);
  switch (action) {
    case 'connect': return connectEmail(d, userId, { ...body, projectId });
    case 'webhook_secret': return saveWebhookSecret(d, userId, { projectId, secret: body.secret });
    case 'disconnect': return disconnectEmail(d, userId, projectId);
    case 'test': return sendTest(d, userId, { ...body, projectId });
    case 'start': return startCampaign(d, userId, { campaignId });
    case 'continue': return continueCampaign(d, userId, { campaignId });
    case 'cancel': return cancelCampaign(d, userId, { campaignId });
    default: throw new ServiceError('invalid_input', 'Unknown action', 400);
  }
}

/** POST /api/webhooks/resend/<connection id>: public, every request must carry a valid Svix signature. */
export async function handleResendHook(req: Request, id: string): Promise<NextResponse> {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ ok: false }, { status: 404 });
    if (!integrationEnvStatus().ready) return NextResponse.json({ ok: false }, { status: 503 });
    const raw = await req.text();
    if (raw.length > 200_000) return NextResponse.json({ ok: false }, { status: 413 });
    const r = await handleResendWebhook(emailDeps(new URL(req.url).origin), id, raw, { id: req.headers.get('svix-id'), timestamp: req.headers.get('svix-timestamp'), signature: req.headers.get('svix-signature') });
    return NextResponse.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } });
  } catch (e) { console.error('[email webhook] unexpected error:', (e as Error).message); return NextResponse.json({ ok: false }, { status: 500 }); }
}

/** /api/unsubscribe/<token>: GET goes to the confirmation page; POST unsubscribes (mail apps' one-click, or the page's button). Marketing only. */
export async function handleUnsubscribe(req: Request, token: string): Promise<NextResponse> {
  const origin = new URL(req.url).origin;
  try {
    if (req.method !== 'POST') return NextResponse.redirect(`${origin}/unsubscribe/${encodeURIComponent(token)}`, 303);
    if (!integrationEnvStatus().ready) return NextResponse.json({ ok: false }, { status: 503 });
    const d = emailDeps(origin);
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim().slice(0, 64) || 'unknown';
    const { data: ok } = await d.admin.rpc('rate_limit_hit', { p_key: `unsub:${ip}`, p_limit: 60, p_window_seconds: 60 });
    if (!ok) return NextResponse.json({ ok: false }, { status: 429 });
    const oneClick = (await req.text()).includes('List-Unsubscribe=One-Click');
    const r = await unsubscribeByToken(d, token, true);
    if (!r.valid) return NextResponse.json({ ok: false }, { status: 400 });
    return oneClick ? NextResponse.json({ ok: true }) : NextResponse.redirect(`${origin}/unsubscribe/${encodeURIComponent(token)}?done=1`, 303);
  } catch (e) { console.error('[unsubscribe] unexpected error:', (e as Error).message); return NextResponse.json({ ok: false }, { status: 500 }); }
}
export async function unsubscribePreview(token: string) {
  if (!integrationEnvStatus().ready) return { valid: false };
  try { return await unsubscribeByToken(emailDeps(null), token, false); } catch { return { valid: false }; }
}
export const runEmailCron = (deadline: number) => runDueEmail(emailDeps(null), deadline);
