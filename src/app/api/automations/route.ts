import { handle } from '@/lib/server/api';
import { automationAction } from '@/lib/server/automation';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const POST = (req: Request) => handle(req, ({ userId, body }) => automationAction(userId, body));
