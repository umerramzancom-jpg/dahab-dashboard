import { handle, str } from '@/lib/server/api';
import { integrationService } from '@/lib/server/integrations';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = (req: Request) => handle(req, ({ userId, body }) => integrationService().connectWoo({ userId, projectId: str(body.projectId), storeUrl: str(body.storeUrl), key: str(body.key), secret: str(body.secret), displayName: str(body.displayName) }));
