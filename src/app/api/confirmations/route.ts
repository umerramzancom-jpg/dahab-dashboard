import { handle } from '@/lib/server/api';
import { confirmationAction } from '@/lib/server/confirmation';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const POST = (req: Request) => handle(req, ({ userId, body }) => confirmationAction(userId, body));
