import 'server-only';
import { createIntegrationService, type IntegrationService } from '@/lib/integrations/service';
import { safeRequest } from '@/lib/integrations/ssrf';
import { adminClient } from './admin';
import { appUrl, keyRing, metaEnv } from './env';

/** Production wiring: the SSRF-safe request function, the real service-role client and the real encryption key. No test switches. */
export function integrationService(): IntegrationService {
  return createIntegrationService({ admin: adminClient(), request: safeRequest, keys: keyRing(), meta: metaEnv() ?? undefined,
    // Orders a sync finds that the webhook never delivered get the same emails, WhatsApp and confirmation as a live order. Loaded on demand: these modules need the integration service themselves.
    onMissedOrders: async (projectId, orders, currency) => { let origin: string; try { origin = appUrl(null); } catch (e) { console.error('[sync] missed orders not processed:', (e as Error).message); return; } const { runOrderHooks } = await import('./order-hooks'); for (const o of orders) await runOrderHooks(origin, projectId, o, currency); } });
}
