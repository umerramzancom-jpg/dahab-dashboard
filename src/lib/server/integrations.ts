import 'server-only';
import { createIntegrationService, type IntegrationService } from '@/lib/integrations/service';
import { safeRequest } from '@/lib/integrations/ssrf';
import { adminClient } from './admin';
import { keyRing, metaEnv } from './env';

/** Production wiring: the SSRF-safe request function, the real service-role client and the real encryption key. No test switches. */
export function integrationService(): IntegrationService {
  return createIntegrationService({ admin: adminClient(), request: safeRequest, keys: keyRing(), meta: metaEnv() ?? undefined });
}
