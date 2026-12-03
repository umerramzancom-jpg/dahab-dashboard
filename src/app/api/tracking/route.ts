import { handle } from '@/lib/server/api';
import { trackingAction } from '@/lib/server/tracking';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = (req: Request) => handle(req, ({ userId, body }) => trackingAction(userId, body));
