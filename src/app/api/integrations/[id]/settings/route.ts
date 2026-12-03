import { handle } from '@/lib/server/api';
import { integrationService } from '@/lib/server/integrations';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = (req: Request, c: { params: Promise<{ id: string }> }) => handle(req, async ({ userId, body }) =>
  integrationService().updateSettings({ userId, integrationId: (await c.params).id, displayName: typeof body.displayName === 'string' ? body.displayName : undefined, config: body.config }));
