import { handle } from '@/lib/server/api';
import { spinAction } from '@/lib/server/spin';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const POST = (req: Request) => handle(req, ({ userId, body }) => spinAction(userId, body));
