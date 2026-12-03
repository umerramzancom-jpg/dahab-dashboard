import { handle, str } from '@/lib/server/api';
import { integrationService } from '@/lib/server/integrations';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = (req: Request, c: { params: Promise<{ id: string }> }) => handle(req, async ({ userId, body }) => integrationService().reconnectWoo({ userId, integrationId: (await c.params).id, key: str(body.key), secret: str(body.secret) }));
