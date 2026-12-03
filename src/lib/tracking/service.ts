// Tracking operations (framework free). The server wrappers in src/lib/server/tracking.ts bind the real service-role client and key.
import { randomBytes, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decryptJson, encryptJson, type KeyRing } from '../integrations/crypto.ts';
import { resolveWooConfig } from '../integrations/config.ts';
import { attachGlobalCosts, loadGlobals } from '../integrations/global-costs-sync.ts';
import { mapOrder } from '../integrations/woo-map.ts';
import { ServiceError } from '../integrations/service-errors.ts';
import { allowedHostsFor, cleanBrowserEvents, hostAllowed, parseBody } from './validate.ts';
import { orderEvents, verifySignature } from './webhook.ts';

const b62 = (n: number) => { let s = ''; while (s.length < n) s += randomBytes(n).toString('base64').replace(/[^A-Za-z0-9]/g, ''); return s.slice(0, n); };
const aad = (siteId: string) => `tracking:${siteId}`;
export interface Reply { status: number; body: Record<string, unknown>; allowOrigin?: string }

/** Public ingest. Never reveals why a request was refused beyond a status code. */
export async function ingestBrowser(admin: SupabaseClient, raw: string, origin: string | null, ip: string, now = Date.now()): Promise<Reply> {
  const p = parseBody(raw);
  if ('error' in p) return { status: p.error === 'too_large' ? 413 : 400, body: { ok: false } };
  const { data: site } = await admin.from('tracking_sites').select('id,enabled,allowed_hosts').eq('public_key', p.key).maybeSingle();
  if (!site || !site.enabled) return { status: 404, body: { ok: false } };
  const hosts = (site.allowed_hosts as string[]) ?? [];
  if (!origin || !hostAllowed(origin, hosts)) return { status: 403, body: { ok: false } };               // only the store's own website may send events
  const { data: ok } = await admin.rpc('rate_limit_hit', { p_key: `trk:${site.id}:${ip}`, p_limit: 120, p_window_seconds: 60 });
  const { data: ok2 } = ok ? await admin.rpc('rate_limit_hit', { p_key: `trk:${site.id}`, p_limit: 3000, p_window_seconds: 60 }) : { data: false };
  if (!ok || !ok2) return { status: 429, body: { ok: false }, allowOrigin: origin };
  const { clean, dropped } = cleanBrowserEvents(p.events, hosts, now);
  if (clean.length === 0) return { status: 202, body: { ok: true, accepted: 0, dropped }, allowOrigin: origin };
  const { error } = await admin.rpc('track_ingest', { p_site: site.id, p_source: 'browser', p_events: clean });
  if (error) { console.error('[track] ingest failed:', error.message); return { status: 500, body: { ok: false }, allowOrigin: origin }; }
  for (const oid of new Set(clean.filter((e) => e.type === 'order_placed' && e.order_id).map((e) => e.order_id!))) await admin.rpc('track_link_order', { p_site: site.id, p_order_external_id: oid });
  return { status: 202, body: { ok: true, accepted: clean.length, dropped }, allowOrigin: origin };
}

/** Signed WooCommerce order webhook: saves the order like a sync would, links it to a customer, and records the journey events. */
export async function processWebhook(admin: SupabaseClient, keys: KeyRing, siteId: string, raw: string, h: { signature: string | null; deliveryId: string | null; topic: string | null }, hooks: { onOrder?: (projectId: string, order: Record<string, unknown>, currency: string) => Promise<void> } = {}): Promise<Reply> {
  const { data: site } = await admin.from('tracking_sites').select('id,user_id,project_id,integration_id,enabled,webhook_secret_enc').eq('id', siteId).maybeSingle();
  if (!site || !site.webhook_secret_enc) return { status: 404, body: { ok: false } };
  let secret: string;
  try { secret = decryptJson<{ secret: string }>(site.webhook_secret_enc, keys, aad(site.id)).value.secret; } catch { return { status: 500, body: { ok: false, error: 'secret_unreadable' } }; }
  // WooCommerce's connection test (sent when you save a webhook) is a bare "webhook_id=<n>" form post with NO signature. It carries no data and changes nothing,
  // so it is answered with a plain OK. Every real delivery is signed and is checked below.
  const isPing = !h.signature && /^webhook_id=\d{1,12}$/.test(raw.trim());
  if (!isPing && !verifySignature(raw, h.signature, secret)) return { status: 401, body: { ok: false } };
  const { data: allowed } = await admin.rpc('rate_limit_hit', { p_key: `wh:${site.id}`, p_limit: 600, p_window_seconds: 60 });
  if (!allowed) return { status: 429, body: { ok: false } };
  if (isPing) return { status: 200, body: { ok: true, ping: true } };
  if (!site.enabled) return { status: 200, body: { ok: true, ignored: 'tracking_disabled' } };

  let order: Record<string, unknown> | null = null;
  try { const j = JSON.parse(raw); if (j && typeof j === 'object' && !Array.isArray(j) && 'id' in j) order = j as Record<string, unknown>; } catch { /* Woo's setup "ping" is a form post, not JSON */ }
  if (!order) return { status: 200, body: { ok: true, ping: true } };
  if (h.deliveryId) {
    const { data: seen } = await admin.from('webhook_deliveries').select('delivery_id').eq('site_id', site.id).eq('delivery_id', h.deliveryId.slice(0, 80)).maybeSingle();
    if (seen) return { status: 200, body: { ok: true, duplicate: true } };
  }
  const { data: integ } = await admin.from('integrations').select('id,status,config').eq('id', site.integration_id).maybeSingle();
  if (!integ || integ.status === 'disconnected') return { status: 410, body: { ok: false, error: 'store_disconnected' } };
  const { data: project } = await admin.from('projects').select('currency,timezone').eq('id', site.project_id).maybeSingle();
  if (!project) return { status: 404, body: { ok: false } };

  const stats = { saved: false, customer: false, events: 0 };
  const cur = typeof order.currency === 'string' ? order.currency.toUpperCase() : null;
  if (!cur || cur === project.currency) {
    const m = mapOrder(order, { timezone: project.timezone, config: resolveWooConfig(integ.config) });
    if (m.order) {
      await attachGlobalCosts(admin, integ.id, [m.order], await loadGlobals(admin, site.project_id));
      const up = await admin.rpc('sync_upsert_orders', { p_integration_id: integ.id, p_orders: [m.order] });
      if (up.error) { console.error('[webhook] save failed:', up.error.message); return { status: 500, body: { ok: false } }; }          // Woo retries later
      stats.saved = true;
      if (m.order.customer) {
        const c = await admin.rpc('crm_link_orders', { p_integration_id: integ.id, p_rows: [{ order_external_id: m.order.external_id, ...m.order.customer }] });
        stats.customer = !c.error;                                                              // a CRM problem never loses the order
      }
    }
  }
  const events = orderEvents(order);
  if (events.length) {
    const r = await admin.rpc('track_ingest', { p_site: site.id, p_source: 'webhook', p_events: events });
    if (r.error) console.error('[webhook] events failed:', r.error.message); else stats.events = events.length;
    await admin.rpc('track_link_order', { p_site: site.id, p_order_external_id: String(order.id) });
  }
  if (stats.saved && hooks.onOrder) { try { await hooks.onOrder(site.project_id, order, project.currency); } catch (e) { console.error('[webhook] order hook failed:', (e as Error).message); } }   // order emails: a problem there never fails the webhook
  if (h.deliveryId) await admin.from('webhook_deliveries').upsert({ site_id: site.id, delivery_id: h.deliveryId.slice(0, 80) }, { onConflict: 'site_id,delivery_id', ignoreDuplicates: true });
  return { status: 200, body: { ok: true, ...stats } };
}

/** Creates the tracking site for a project (owner only) and returns the webhook secret ONCE. */
export async function setupSite(admin: SupabaseClient, keys: KeyRing, userId: string, projectId: string): Promise<{ siteId: string; webhookSecret: string }> {
  const { data: project } = await admin.from('projects').select('id').eq('id', projectId).eq('user_id', userId).maybeSingle();
  if (!project) throw new ServiceError('not_found', 'Project not found', 404);
  const { data: integ } = await admin.from('integrations').select('id,external_account_id').eq('project_id', projectId).eq('provider', 'woocommerce').neq('status', 'disconnected').order('created_at').limit(1).maybeSingle();
  if (!integ) throw new ServiceError('invalid_input', 'Connect your WooCommerce store first (Integrations), then set up tracking.', 400);
  const { data: existing } = await admin.from('tracking_sites').select('id').eq('project_id', projectId).maybeSingle();
  if (existing) throw new ServiceError('invalid_input', 'Tracking is already set up for this project.', 409);
  const id = randomUUID(), secret = `whsec_${b62(40)}`;
  const { error } = await admin.from('tracking_sites').insert({ id, user_id: userId, project_id: projectId, integration_id: integ.id, public_key: `pk_${b62(32)}`,
    allowed_hosts: allowedHostsFor(integ.external_account_id), webhook_secret_enc: encryptJson({ secret }, keys.current, aad(id)) });
  if (error) throw new ServiceError('internal', 'Could not set up tracking', 500);
  return { siteId: id, webhookSecret: secret };
}
export async function rotateSecret(admin: SupabaseClient, keys: KeyRing, userId: string, projectId: string): Promise<{ webhookSecret: string }> {
  const { data: site } = await admin.from('tracking_sites').select('id').eq('project_id', projectId).eq('user_id', userId).maybeSingle();
  if (!site) throw new ServiceError('not_found', 'Tracking is not set up yet', 404);
  const secret = `whsec_${b62(40)}`;
  const { error } = await admin.from('tracking_sites').update({ webhook_secret_enc: encryptJson({ secret }, keys.current, aad(site.id)) }).eq('id', site.id);
  if (error) throw new ServiceError('internal', 'Could not change the secret', 500);
  return { webhookSecret: secret };
}
