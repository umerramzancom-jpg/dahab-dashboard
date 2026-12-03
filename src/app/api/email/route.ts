import { handle } from '@/lib/server/api';
import { emailAction } from '@/lib/server/email';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const POST = (req: Request) => handle(req, ({ userId, body }) => emailAction(userId, body, new URL(req.url).origin));
