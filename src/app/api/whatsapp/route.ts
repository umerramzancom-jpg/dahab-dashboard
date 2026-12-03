import { handle } from '@/lib/server/api';
import { whatsappAction } from '@/lib/server/whatsapp';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const POST = (req: Request) => handle(req, ({ userId, body }) => whatsappAction(userId, body, new URL(req.url).origin));
