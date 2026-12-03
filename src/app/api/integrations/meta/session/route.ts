import { handle, str } from '@/lib/server/api';
import { integrationService } from '@/lib/server/integrations';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = (req: Request) => handle(req, ({ userId, body }) => integrationService().metaSession({ userId, sessionId: str(body.sessionId) }));
