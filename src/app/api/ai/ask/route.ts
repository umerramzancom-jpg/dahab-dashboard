import { handleAsk } from '@/lib/server/ai';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const POST = (req: Request) => handleAsk(req);
